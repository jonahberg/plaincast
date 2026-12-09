// Vercel serverless function: one-line plain-English "what changed since the
// last AFD issuance" per office. Diffs the latest two AFDs at the paragraph
// level and summarizes the delta via Claude Haiku (AI Gateway), cached per
// issuance so AI runs at most once per (office, issuance).
import { generateText } from 'ai';
import { OFFICE_NAMES } from '../docs/js/offices.js';
import { fetchAFDList, fetchAFDProduct, productUrlFromItem } from './_utils.js';
import { sendError } from './_errors.js';
import { changelogKey, sharedGet, sharedSetReported, CHANGELOG_TTL } from './_shared-cache.js';
import { MODEL, PROVIDER_OPTIONS, logModelCall } from './_model.js';
import { createColdBudget, overCapacityError, rejectUnknownParams, sendOverCapacity } from './_query-guard.js';

// Instance-wide cap on cold model calls per minute (rotating IPs defeat the
// per-IP limit; each cold issuance pair is one call).
export const coldBudget = createColdBudget(60);

// currentProductId -> { changelog, since, updated, time }
const cache = new Map();
// office -> { payload, time }: skips the NWS list fetch on the hot no-id path.
// 5 minutes is well inside the CDN's own s-maxage=3600 staleness window.
const latestMemo = new Map();
const LATEST_MEMO_TTL = 5 * 60 * 1000;
const inFlight = new Map(); // office|id -> Promise<payload> (dedup concurrent misses)

// Per-IP rate limit — every other model-calling endpoint has one; the ledger
// fans this endpoint out per timeline entry, so it must not be the soft spot.
const rateLimitMap = new Map();
const RATE_LIMIT_WINDOW = 60 * 1000;
const RATE_LIMIT_MAX = 30; // one AI call per cache-cold issuance pair

function checkRateLimit(ip) {
    const now = Date.now();
    const entry = rateLimitMap.get(ip);
    if (!entry) {
        rateLimitMap.set(ip, { timestamps: [now] });
        return true;
    }
    entry.timestamps = entry.timestamps.filter(t => now - t < RATE_LIMIT_WINDOW);
    if (entry.timestamps.length >= RATE_LIMIT_MAX) return false;
    entry.timestamps.push(now);
    return true;
}

const rateLimitCleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of rateLimitMap) {
        entry.timestamps = entry.timestamps.filter(t => now - t < RATE_LIMIT_WINDOW);
        if (entry.timestamps.length === 0) rateLimitMap.delete(ip);
    }
    if (rateLimitMap.size > 10_000) rateLimitMap.clear();
}, 5 * 60 * 1000);
rateLimitCleanupTimer.unref?.();
const CACHE_TTL = 4 * 60 * 60 * 1000; // 4h (an AFD is stable until the next issuance)
const CACHE_MAX = 300;

function setCache(id, payload) {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(id, { ...payload, time: Date.now() });
}

// The shared store mirrors exactly what the in-memory cache keeps: the
// "nothing changed" verdict and the model's verdict (a sentence, or null for
// a trivial change). Never a transient failure. The value carries the office
// and id it answers for; a reader treats any other entry as a miss.
// Resolves true when the write landed.
function storeShared(office, currentId, payload) {
    return sharedSetReported(changelogKey(office, currentId), { office, id: currentId, ...payload }, { ttl: CHANGELOG_TTL });
}

function sharedVerdict(entry, office, currentId) {
    if (!entry || typeof entry !== 'object') return null;
    if (entry.office !== office || entry.id !== currentId) return null;
    if (entry.changelog !== null && typeof entry.changelog !== 'string') return null;
    if (entry.transient) return null;
    return {
        changelog: entry.changelog,
        since: entry.since ?? null,
        updated: entry.updated ?? null,
        ...(entry.trivial ? { trivial: true } : {}),
    };
}

function paragraphs(text) {
    return String(text || '')
        .split(/\n\s*\n+/)
        .map(p => p.replace(/\s+/g, ' ').trim())
        .filter(Boolean);
}

function normPara(p) {
    return p.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
}

// Paragraphs present in the current AFD but not the previous one (added or
// reworded), skipping short lines, headers, signatures and "None." noise.
export function changedParagraphs(prevText, currText) {
    const prevSet = new Set(paragraphs(prevText).map(normPara));
    return paragraphs(currText).filter(p => {
        if (/^\$\$|^&&/.test(p)) return false;
        const n = normPara(p);
        if (n.length < 60) return false; // headers, short lines, "none", TAF stubs
        return !prevSet.has(n);
    });
}

// ── The changelog core ───────────────────────────────────────────────
// Shared by this endpoint and the scheduled poller (api/cron-refresh.js):
// one prompt, one verdict rule, one shared-cache key per current issuance.
//
// The verdict for CURRENT (id currentId, text currText, issued `updated`)
// against its predecessor (prevText, issued `since`). Resolves with
// { payload } for a real verdict (a sentence, or null for "nothing changed"
// or a trivial change), already stored in memory and the shared store; or
// { transient: true } for an empty model answer, which is never stored.
// `charge()` is asked for the one model call and must return true, or this
// throws over_capacity. A model error is thrown to the caller.
// `stored` reports whether the shared write landed; `maxRetries` is passed
// only by the poller (0: one reserved call is one request).
export async function summarizeChange({ office, currentId, currText, prevText, since, updated, charge, maxRetries }) {
    const changes = changedParagraphs(prevText, currText).slice(0, 6);
    if (changes.length === 0) {
        const payload = { changelog: null, since, updated };
        let stored = false;
        if (currentId) {
            setCache(currentId, payload);
            stored = await storeShared(office, currentId, payload);
        }
        return { payload, stored };
    }

    // Verdicts are stored in the shared cache, which survives deploys:
    // bump the version in api/_shared-cache.js when this output's rules
    // change.
    const system = `You summarize what changed between two consecutive National Weather Service Area Forecast Discussions. Given the NEW or CHANGED passages from the latest update, write ONE warm, plain-English sentence (max ~30 words) describing what changed for a general reader: shifts in timing, rain or snow chances, temperatures, hazards, or forecaster confidence. Describe only what the passages say changed: never add advice, warnings, calls to action, or reassurance that the forecaster did not write (the warmth is in the wording, not in added comfort), because readers rely on this text containing only what the forecaster wrote. No preamble, no markdown, no lists, no quotes. If the changes are purely administrative or trivial (minor wording, aviation/TAF codes only), respond with exactly: NONE`;
    const prompt = `Forecast office: ${OFFICE_NAMES[office]}.\n\nNEW OR CHANGED PASSAGES FROM THE LATEST UPDATE:\n\n${changes.join('\n\n')}`;

    if (!charge()) throw overCapacityError();
    const result = await generateText({
        model: MODEL,
        providerOptions: PROVIDER_OPTIONS,
        system,
        prompt,
        maxOutputTokens: 240,
        abortSignal: AbortSignal.timeout(15000),
        ...(maxRetries === undefined ? {} : { maxRetries }),
    });
    logModelCall('changelog', result);

    let changelog = (result.text || '').trim();
    let trivial = false;
    if (result.finishReason === 'content-filter' || /^none[.!]?$/i.test(changelog)) {
        changelog = null;
        trivial = true; // a real verdict: the changes aren't newsworthy
    } else if (!changelog) {
        // Empty model output is a transient failure, not a verdict — do
        // not cache it anywhere or the ledger fabricates "minor refinements".
        return { transient: true };
    }

    const payload = { changelog, since, updated, ...(trivial ? { trivial } : {}) };
    let stored = false;
    if (currentId) {
        setCache(currentId, payload);
        stored = await storeShared(office, currentId, payload);
    }
    return { payload, stored };
}

// Whether summarizeChange would call the model for this pair (the poller
// reserves the call against its daily budget first).
export function needsModelCall(prevText, currText) {
    return changedParagraphs(prevText, currText).length > 0;
}

// Requests for a specific (non-latest) issuance pair get long CDN caching —
// a completed pair of AFDs never changes, so the summary is effectively
// immutable. The latest pair keeps a shorter window (a newer AFD supersedes it).
const LATEST_CACHE = 'public, s-maxage=900, stale-while-revalidate=3600';
const PINNED_CACHE = 'public, s-maxage=86400, stale-while-revalidate=604800';

export default async function handler(req, res) {
    if (req.method !== 'GET') return sendError(res, 405, 'method_not_allowed', 'GET only', { allow: ['GET'] });
    if (rejectUnknownParams(req, res, ['office', 'id'])) return;

    const office = String(req.query.office ?? '').toUpperCase(); // String(): a repeated ?office= arrives as an array
    if (!OFFICE_NAMES[office]) return sendError(res, 400, 'invalid_office', 'Invalid office');

    // Optional: pin the summary to a specific issuance (?id=<productId>) so the
    // changelog timeline can label every retained edition, not just the latest.
    const pinnedId = typeof req.query.id === 'string' ? req.query.id.trim() : '';
    if (pinnedId && (pinnedId.length > 64 || !/^[\w.:-]+$/.test(pinnedId))) {
        return sendError(res, 400, 'invalid_id', 'Invalid id');
    }

    const clientIp = req.headers?.['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || 'unknown';
    if (!checkRateLimit(clientIp)) {
        return sendError(res, 429, 'rate_limited', 'Too many requests. Please try again later.');
    }

    if (!pinnedId) {
        const memo = latestMemo.get(office);
        if (memo && Date.now() - memo.time < LATEST_MEMO_TTL) {
            res.setHeader('Cache-Control', LATEST_CACHE);
            return res.status(200).json({ ...memo.payload, cached: true });
        }
    }

    // In-flight dedup: N readers hitting the same cold (office, issuance) in the
    // memo window must share ONE cold pass (list + product fetches + diff +
    // generateText), not each fire a model call. The pinned path knows its id
    // up front (that id IS the current of the diff pair); the latest path keys
    // on office. The shared promise wraps the WHOLE cold path and is registered
    // synchronously, so there is no await-window for a duplicate run to start.
    const flightKey = pinnedId ? `${office}|${pinnedId}` : office;
    const pending = inFlight.get(flightKey);
    if (pending) {
        try {
            const r = await pending;
            if (r.cacheHeader) res.setHeader('Cache-Control', r.cacheHeader);
            return res.status(r.status).json({ ...r.body, cached: true });
        } catch (err) {
            if (err?.code === 'over_capacity') return sendOverCapacity(res, err);
            // Mirror the cold-path soft-fail so a shared failure doesn't leak
            // an error status to piggybacking readers.
            res.setHeader('Cache-Control', 'public, s-maxage=60');
            return res.status(200).json({ changelog: null, transient: true });
        }
    }

    // Each branch returns a { status, cacheHeader, body } descriptor; the body
    // carries its own `cached` flag where the original responses set one.
    const work = (async () => {
        const list = await fetchAFDList(office, { signal: AbortSignal.timeout(8000) });
        let items;
        let cacheHeader = LATEST_CACHE;
        if (pinnedId) {
            const idx = list.findIndex(it => (it?.id || it?.['@id']) === pinnedId);
            if (idx === -1 || idx + 1 >= list.length) {
                // Unknown or oldest-retained issuance: nothing to diff against.
                return { status: 200, cacheHeader: 'public, s-maxage=3600', body: { changelog: null } };
            }
            items = [list[idx], list[idx + 1]];
            if (idx > 0) cacheHeader = PINNED_CACHE;
        } else {
            items = list.slice(0, 2);
        }
        if (items.length < 2) {
            return { status: 200, cacheHeader: 'public, s-maxage=600', body: { changelog: null } };
        }

        const currentId = items[0]?.id || items[0]?.['@id'] || null;
        const hit = currentId && cache.get(currentId);
        if (hit && Date.now() - hit.time < CACHE_TTL) {
            return { status: 200, cacheHeader, body: { changelog: hit.changelog, since: hit.since, updated: hit.updated, cached: true } };
        }
        // Shared store (api/_shared-cache.js): a verdict another instance in
        // this region already reached is served like an in-memory hit (and
        // kept in memory), so it costs no product fetches and no model call.
        // The page functions read the same entry for their boot data.
        const shared = currentId ? sharedVerdict(await sharedGet(changelogKey(office, currentId)), office, currentId) : null;
        if (shared) {
            setCache(currentId, shared);
            return { status: 200, cacheHeader, body: { changelog: shared.changelog, since: shared.since, updated: shared.updated, cached: true } };
        }

        const [currProd, prevProd] = await Promise.all([
            fetchAFDProduct(productUrlFromItem(items[0]), { signal: AbortSignal.timeout(8000) }),
            fetchAFDProduct(productUrlFromItem(items[1]), { signal: AbortSignal.timeout(8000) }),
        ]);
        const currText = typeof currProd?.productText === 'string' ? currProd.productText : '';
        const prevText = typeof prevProd?.productText === 'string' ? prevProd.productText : '';
        const since = prevProd?.issuanceTime || null;
        const updated = currProd?.issuanceTime || null;
        if (!currText || !prevText) return { status: 200, cacheHeader: null, body: { changelog: null } };

        const verdict = await summarizeChange({
            office, currentId, currText, prevText, since, updated,
            charge: () => coldBudget.take(),
        });
        if (verdict.transient) {
            return { status: 200, cacheHeader: 'public, s-maxage=60', body: { changelog: null, since, updated, transient: true } };
        }
        if (!pinnedId) latestMemo.set(office, { payload: verdict.payload, time: Date.now() });
        return { status: 200, cacheHeader, body: { ...verdict.payload, cached: false } };
    })();
    inFlight.set(flightKey, work); // no await between creation and registration

    try {
        let r;
        try {
            r = await work;
        } finally {
            inFlight.delete(flightKey);
        }
        if (r.cacheHeader) res.setHeader('Cache-Control', r.cacheHeader);
        return res.status(r.status).json(r.body);
    } catch (err) {
        // Over budget is NOT a soft-fail: a 200 {transient} would sit in the
        // CDN for a minute; a no-store 503 lets the next reader retry.
        if (err?.code === 'over_capacity') return sendOverCapacity(res, err);
        console.error('Changelog error:', err);
        // Soft-fail: the feature simply doesn't render rather than erroring the
        // page — but let the CDN absorb failure storms for a minute. transient
        // tells the client this was a failure, not a "nothing changed" verdict.
        res.setHeader('Cache-Control', 'public, s-maxage=60');
        return res.status(200).json({ changelog: null, transient: true });
    }
}
