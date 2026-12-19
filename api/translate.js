// Vercel serverless function: AI translation of AFD sections via Claude Haiku

import { createHash } from 'node:crypto';
import { generateText } from 'ai';
import { OFFICE_TIMEZONES, SECTION_NAMES } from '../docs/js/offices.js';
import { fetchAFDList, fetchAFDProduct, productUrlFromItem } from './_utils.js';
import { sendError } from './_errors.js';
import { displaySections } from './_translatable.js';
import { isUntranslatable } from '../docs/js/untranslatable.js';
import { clientAddress, createRateLimit } from './_rate-limit.js';
import { createColdBudget, overCapacityError, sendOverCapacity } from './_query-guard.js';
import { MODEL, PROVIDER_OPTIONS, logModelCall } from './_model.js';
// The client parser, imported so verification matches what browsers send.
// Pure module (relative imports only); shadcn/package.json is type:module.
import { parseSections } from '../shadcn/src/lib/afd.js';
import { annotateZuluTimes, stripHeaderStamp } from './_forecast-time.js';
import { buildSystemPrompt } from './_translation-prompt.js';
import { sanitizeTranslation } from './_translation-output.js';

export { annotateZuluTimes, stripHeaderStamp, buildSystemPrompt, sanitizeTranslation };
export { getTranslationCalendarContext, sectionWrittenTime } from './_forecast-time.js';

// Translation cache: keyed on sha256(whitespace-normalized text + canonical
// section + office), 4-hour TTL
// Fluid Compute shares instances across concurrent requests, so this persists.
// The key deliberately EXCLUDES client-supplied issuanceTime and uses a bucketed
// section label: any client-varied key component is a cache-bust lever where each
// variant of otherwise-identical text forces a fresh billable AI call.
const translationCache = new Map();
const CACHE_TTL = 4 * 60 * 60 * 1000; // 4 hours (NWS issues AFDs ~3-4x daily)
const CACHE_MAX = 500; // max entries to prevent unbounded growth

function cacheKey(text, sectionKey, office) {
    // Whitespace-normalized so reflowing a real section can't bust the cache;
    // a cryptographic hash so no crafted text can collide with a real entry.
    return createHash('sha256')
        .update(`${normalizeForMatch(text)}|${sectionKey}|${office}`)
        .digest('base64url');
}

// Bucket a free-text section label into a bounded set of canonical keys for
// caching. The prompt gets the canonical label too (promptSectionLabel), never
// the raw one: the raw label isn't in the cache key, so letting it steer the
// output would let one caller poison the entry every reader shares.
// "Near Term" is a display name too: a NEAR TERM beside a SHORT TERM keeps its
// own key (shadcn/src/lib/afd.js sectionDisplayKeys), and its label must not
// fold back into "Short Term".
const DISPLAY_SECTIONS = new Map(
    [...Object.values(SECTION_NAMES), 'Near Term'].map(v => [v.toUpperCase(), v])
);
export function canonicalSectionKey(label) {
    if (typeof label !== 'string' || !label.trim()) return 'OTHER';
    let u = label.toUpperCase()
        .replace(/\s*\([^)]*\)\s*$/, '')   // trailing (TDY-TUE) qualifiers
        .replace(/\s*\/[^/]*\/\s*$/, '')   // trailing /THROUGH TONIGHT/ qualifiers
        .replace(/\s+/g, ' ')
        .trim();
    if (DISPLAY_SECTIONS.has(u)) return DISPLAY_SECTIONS.get(u);
    if (SECTION_NAMES[u]) return SECTION_NAMES[u];
    for (const [k, v] of Object.entries(SECTION_NAMES)) {
        if (u.startsWith(k)) return v;
    }
    return 'OTHER';
}

// The section name the prompt sees: the canonical display name, or null
// (→ "Unknown") for labels that bucket to OTHER.
export function promptSectionLabel(sectionKey) {
    return sectionKey && sectionKey !== 'OTHER' ? sectionKey : null;
}

function getCachedTranslation(text, sectionKey, office) {
    const key = cacheKey(text, sectionKey, office);
    const entry = translationCache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.time > CACHE_TTL) {
        translationCache.delete(key);
        return null;
    }
    // LRU touch: move to end of Map iteration order
    translationCache.delete(key);
    translationCache.set(key, entry);
    return entry.translation;
}

function setCachedTranslation(text, sectionKey, office, translation) {
    // Evict oldest entries if at capacity
    if (translationCache.size >= CACHE_MAX) {
        const oldest = translationCache.keys().next().value;
        translationCache.delete(oldest);
    }
    const key = cacheKey(text, sectionKey, office);
    translationCache.set(key, { translation, time: Date.now() });
}

// Rate limiting: per-IP sliding window (defense-in-depth alongside gateway limits)
const checkRateLimit = createRateLimit(30);
// Match the whole-edition budget. Only the owner of a verified cache
// miss pays, regardless of how many callers share its promise.
export const coldBudget = createColdBudget(60);

// Unverified text during an NWS outage gets tighter limits per IP and
// across the instance. Never share these requests or cache their output.
const checkDegradedRateLimit = createRateLimit(5);
const degradedBudget = createColdBudget(30);
const DEGRADED_TEXT_MAX = 6000;
const DEGRADED_MAX_TOKENS = 1024;

// ── AFD-source verification ──────────────────────────────────────────
// Only translate text that actually appears in the office's recent AFD, so the
// public endpoint can't be used to translate arbitrary (billable) text.
// An AFD is identical for everyone for hours, so this is cached per office.
const afdTextCache = new Map(); // office -> { products: [{sections, issuanceTime}], time }
const AFD_TEXT_TTL = 10 * 60 * 1000; // 10 min

// Case-sensitive on purpose: the cache key is built from this same
// normalization, so any variation it tolerates is variation that can't be a
// cache-bust lever.
function normalizeForMatch(s) {
    return String(s).replace(/\$\$|&&/g, ' ').replace(/\s+/g, ' ').trim();
}

// Exact-section verification (Sep 28 2026 audit). The old check accepted any
// 20+ char contiguous slice of a recent product, so every distinct slice (and
// every one of ~12 section labels) was a fresh billed model call. Now the text
// must EQUAL — after whitespace normalisation — one whole section body, and
// the section label comes from the matched section, never the client.
//
// The index is built with the CLIENT parser first (shadcn/src/lib/afd.js
// parseSections: exactly what the React app POSTs — it also strips forecaster
// signatures, which extractSections does not), then the server parser, so a
// section either parser produces verifies. Measured against the live latest
// AFD of all 68 offices: see tests/translate-section-parity.test.js.
//
// A section the shared rule never translates (docs/js/untranslatable.js:
// tables and sections under 25 words) is not indexed, so a client that still
// asks for one (an old build) gets the 403 and keeps the regex text.
const UNTRANSLATED_SECTIONS = new Set(['Active Alerts']);

export function buildSectionIndex(productText) {
    const index = new Map(); // normalized section text -> canonical section key
    index.sourceText = new Map(); // normalized section text -> the server-parsed section text
    const add = (key, text) => {
        const sectionKey = canonicalSectionKey(key);
        if (UNTRANSLATED_SECTIONS.has(sectionKey)) return;
        if (isUntranslatable(key, text)) return;
        const n = normalizeForMatch(text);
        if (n.length < 20 || index.has(n)) return;
        index.set(n, sectionKey);
        // The parser's own text for that section: the prompt is built from
        // THIS, never from the client's reflow of it (same normalized key,
        // so one cache entry can only ever hold one prompt's answer).
        index.sourceText.set(n, text);
    };
    if (typeof productText !== 'string' || !productText) return index;
    try {
        for (const s of parseSections(productText).sections) add(s.key, s.text);
    } catch { /* fall through to the server parser */ }
    // The server parser's sections under the same per-product display keys.
    for (const s of displaySections(productText)) add(s.display, s.text);
    return index;
}

// The matched product AND section — the product's issuanceTime is the
// trusted calendar context; the section key is the trusted label.
export function findMatchingSection(text, products) {
    const n = normalizeForMatch(text);
    if (n.length < 20) return null;
    for (const product of products) {
        const sectionKey = product.sections?.get(n);
        if (sectionKey) return { product, sectionKey, text: product.sections.sourceText?.get(n) ?? null };
    }
    return null;
}

// Fallback requests arrive in bursts, one POST per section. Share the
// office verification work, and only share model calls after verification.
const pendingProducts = new Map();
const pendingTranslations = new Map();

function sharePending(pending, key, start) {
    if (!pending.has(key)) {
        pending.set(key, start().finally(() => pending.delete(key)));
    }
    return pending.get(key);
}

async function getOfficeAFDProducts(office) {
    const entry = afdTextCache.get(office);
    if (entry && Date.now() - entry.time < AFD_TEXT_TTL) return entry.products;
    return sharePending(pendingProducts, office, () => fetchOfficeProducts(office));
}

async function fetchOfficeProducts(office) {
    // Cover the last few issuances so history-browsing still verifies.
    const items = (await fetchAFDList(office, { signal: AbortSignal.timeout(8000) })).slice(0, 4);
    const settled = await Promise.all(items.map(async (item) => {
        try {
            const url = productUrlFromItem(item);
            if (!url) return null;
            const prod = await fetchAFDProduct(url, { signal: AbortSignal.timeout(8000) });
            if (typeof prod?.productText !== 'string') return null;
            return {
                sections: buildSectionIndex(prod.productText),
                issuanceTime: typeof prod.issuanceTime === 'string' ? prod.issuanceTime : null,
            };
        } catch { return null; }
    }));
    const products = settled.filter(Boolean);
    if (products.length) afdTextCache.set(office, { products, time: Date.now() });
    return products;
}

export default async function handler(req, res) {
    // CORS
    const allowedOrigins = ['https://plaincast.live', 'https://www.plaincast.live'];
    const origin = req.headers.origin;
    if (allowedOrigins.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
    }
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') return sendError(res, 405, 'method_not_allowed', 'POST only', { allow: ['POST'] });

    // Rate limiting
    const clientIp = clientAddress(req);
    if (!checkRateLimit(clientIp)) {
        return sendError(res, 429, 'rate_limited', 'Too many requests. Please try again later.');
    }

    // Vercel parses the JSON body lazily: reading req.body on a malformed
    // payload THROWS, which used to escape as an unstructured 500.
    let body;
    try {
        body = req.body;
    } catch {
        return sendError(res, 400, 'invalid_request', 'Invalid request body');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendError(res, 400, 'invalid_request', 'Invalid request body');
    }

    const { text, section, office, issuanceTime } = body;
    const officeCode = typeof office === 'string' ? office.toUpperCase() : office;
    const hasSection = section !== undefined && section !== null && section !== '';
    const hasOffice = office !== undefined && office !== null && office !== '';
    const sectionLabel = typeof section === 'string' ? section.trim().replace(/[ \t]+/g, ' ') : section;
    if (typeof text !== 'string' || text.length < 20) return sendError(res, 400, 'invalid_request', 'Text too short');
    if (text.length > 10000) return sendError(res, 400, 'invalid_request', 'Text too long');

    // Validate section and office to prevent prompt injection via system prompt
    if (hasSection && (typeof section !== 'string' || !sectionLabel || sectionLabel.length > 100 || /[\r\n\u0000-\u001F\u007F]/.test(section))) {
        return sendError(res, 400, 'invalid_request', 'Invalid section');
    }
    if (hasOffice && (typeof office !== 'string' || !OFFICE_TIMEZONES[officeCode])) {
        return sendError(res, 400, 'invalid_office', 'Invalid office');
    }
    // Office is required — it's the key for AFD-source verification below.
    if (!hasOffice) {
        return sendError(res, 400, 'invalid_office', 'Office required');
    }
    if (issuanceTime !== undefined && (typeof issuanceTime !== 'string' || issuanceTime.length > 50)) {
        return sendError(res, 400, 'invalid_request', 'Invalid issuanceTime');
    }

    // Fast path: a verified entry under the client's label bucket. Only
    // verified translations are ever cached, so a hit is safe to serve before
    // verification; the authoritative lookup (matched label) is below.
    const clientSectionKey = canonicalSectionKey(sectionLabel);
    const cached = getCachedTranslation(text, clientSectionKey, officeCode);
    if (cached) {
        return res.status(200).json({ translation: cached, cached: true });
    }

    // Anti-abuse: only translate text that appears in this office's recent AFD.
    // Fail open if NWS is unreachable so a real outage doesn't kill translation,
    // but clamp rate/size/output in that unverified (degraded) mode.
    let afdProducts = [];
    try { afdProducts = await getOfficeAFDProducts(officeCode); } catch { afdProducts = []; }
    const degraded = afdProducts.length === 0;
    let matchedProduct = null;
    // The label comes from the matched section; the client's label is used
    // only in degraded mode, where nothing is cached.
    let sectionKey = clientSectionKey;
    // What the model reads: the server's own parse of the matched section.
    // The client's text only proves which section it is (and is the cache
    // key after normalisation); in degraded mode there is nothing else.
    let sourceText = text;
    if (!degraded) {
        const match = findMatchingSection(text, afdProducts);
        if (!match) {
            return sendError(res, 403, 'forbidden', 'Text does not match a current forecast');
        }
        matchedProduct = match.product;
        sectionKey = match.sectionKey;
        sourceText = match.text || text;
        const hit = getCachedTranslation(text, sectionKey, officeCode);
        if (hit) return res.status(200).json({ translation: hit, cached: true });
    } else {
        console.warn(`[translate] degraded mode (AFD source unavailable): office=${officeCode}`);
        if (!checkDegradedRateLimit(clientIp) || !degradedBudget.take()) {
            return sendError(res, 429, 'rate_limited', 'Too many requests. Please try again later.');
        }
        if (text.length > DEGRADED_TEXT_MAX) {
            return sendError(res, 400, 'invalid_request', 'Text too long');
        }
        // No product to match against: the shared rule judges the client's
        // own label and text (an old client asking for a table or a short
        // note gets the same refusal as when NWS is up).
        if (isUntranslatable(sectionLabel || '', text)) {
            return sendError(res, 403, 'forbidden', 'This section is not translated');
        }
    }

    // Calendar context: trust the matched product's issuance time over the
    // client's claim; the client value is only a hint when NWS is unreachable.
    const promptIssuanceTime = degraded ? issuanceTime : matchedProduct.issuanceTime;
    // The section's stamp gives its written time. Read from the server's
    // text, so a reflowed copy of the same section cannot change the prompt
    // behind one cache key.
    const generate = async () => {
        if (!degraded && !coldBudget.take()) throw overCapacityError();
        const systemPrompt = buildSystemPrompt({ section: promptSectionLabel(sectionKey), office: officeCode, issuanceTime: promptIssuanceTime, text: sourceText });
        const result = await generateText({
            model: MODEL,
            providerOptions: PROVIDER_OPTIONS,
            system: systemPrompt,
            // The stamp leaves the prompt only; the cache key is the normalized text.
            prompt: annotateZuluTimes(stripHeaderStamp(sourceText), officeCode, promptIssuanceTime),
            maxOutputTokens: degraded ? DEGRADED_MAX_TOKENS : 2048,
            abortSignal: AbortSignal.timeout(15000),
        });
        logModelCall(degraded ? 'translate:degraded' : 'translate', result);
        if (result.finishReason === 'content-filter') return { refused: true };
        const translation = sanitizeTranslation(result.text || '', { office: officeCode, issuanceTime: promptIssuanceTime });
        if (translation && !degraded) setCachedTranslation(text, sectionKey, officeCode, translation);
        return { translation };
    };

    try {
        const { translation, refused } = degraded ? await generate()
            : await sharePending(pendingTranslations, cacheKey(text, sectionKey, officeCode), generate);
        if (refused) {
            return sendError(res, 503, 'upstream_error', 'Translation skipped for this section', { reason: 'content-filter' });
        }

        if (!translation) {
            return sendError(res, 502, 'upstream_error', 'Empty translation');
        }

        if (degraded) {
            // Unverified text translated against a CLIENT-SUPPLIED issuance
            // time: never write it to the shared cache (one caller's lie
            // about the date would be served to everyone for 4 h), and keep
            // it off any CDN/browser cache.
            res.setHeader('Cache-Control', 'no-store');
            return res.status(200).json({ translation, cached: false, degraded: true });
        }

        return res.status(200).json({ translation, cached: false });
    } catch (err) {
        if (err?.code === 'over_capacity') return sendOverCapacity(res, err);
        if (err.name === 'AbortError' || err.name === 'TimeoutError') {
            return sendError(res, 504, 'timeout', 'Translation timed out');
        }
        console.error('Translation error:', err);
        return sendError(res, 500, 'internal_error', 'Internal error');
    }
}
