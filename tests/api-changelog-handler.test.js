import { describe, it, expect, mock, beforeEach, afterEach } from 'bun:test';
import { memoryBackend } from './shared-cache-backend.js';

let generateCalls = 0;
let mockGenerateText = async () => ({
    text: 'Rain chances rose for Thursday and the forecaster grew more confident about the weekend warmup.',
    finishReason: 'stop',
});
mock.module('ai', () => ({ generateText: (...args) => { generateCalls += 1; return mockGenerateText(...args); } }));

// items[0] = current, items[1] = previous. productUrlFromItem -> item.id,
// fetchAFDProduct(url) -> the matching product.
let mockItems = [];
let mockProducts = {};
let mockListThrows = false;
let listCalls = 0;
let mockListDelay = 0; // ms: widen the cold window so concurrent misses overlap
let mockItemsByOffice = null; // office -> items, so distinct offices get distinct issuances
let productCalls = 0;
mock.module('../api/_utils.js', () => ({
    // A module mock replaces the WHOLE module process-wide (Bun mocks are
    // global), so the National Desk fetchers must be stubbed here too —
    // omitting them makes api/national-desk.js fail to link when this file
    // loads first. Stub every export of _utils.js, always.
    fetchSevereAlerts: async () => [],
    fetchAlertTotals: async () => null,
    fetchSpcDy1: async () => null,
    fetchSpcOutlook: async () => null,
    fetchAlertById: async () => null,
    fetchAFDList: async (office) => {
        listCalls += 1;
        if (mockListDelay) await new Promise(r => setTimeout(r, mockListDelay));
        if (mockListThrows) throw new Error('NWS down');
        return (mockItemsByOffice && mockItemsByOffice[office]) || mockItems;
    },
    fetchAFDProduct: async (url) => { productCalls += 1; return mockProducts[url] || {}; },
    productUrlFromItem: (item) => item?.id || null,
}));

import { changedParagraphs } from '../api/_changed-paragraphs.js';
const { default: handler, coldBudget } = await import('../api/changelog.js');
const { __setSharedCacheBackendForTests, changelogKey, CHANGELOG_TTL } = await import('../api/_shared-cache.js');

// The shared store is module state shared by every test file: always reset.
afterEach(() => __setSharedCacheBackendForTests(null));

function createRes() {
    return {
        statusCode: 200, headers: {}, body: null, ended: false,
        setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
        status(c) { this.statusCode = c; return this; },
        json(d) { this.body = d; this.ended = true; return this; },
        send(d) { this.body = d; this.ended = true; return this; },
        end() { this.ended = true; return this; },
    };
}
const createReq = (o = {}) => ({ method: 'GET', query: {}, ...o });

const PREV = `.SYNOPSIS...High pressure keeps the region dry and mild through midweek with seasonable temperatures and light winds across the valleys.

$$`;
// Current AFD: the synopsis paragraph is reworded (a "changed" paragraph).
const CURR = `.SYNOPSIS...A cold front now arrives Thursday afternoon bringing a good chance of showers and noticeably cooler temperatures behind it across the valleys and coast.

$$`;

let idCounter = 0;
function setScenario({ curr = CURR, prev = PREV, items } = {}) {
    const curId = `cur-${idCounter++}`;
    mockItems = items || [{ id: curId }, { id: 'prev-x' }];
    mockProducts = {
        [mockItems[0]?.id]: { productText: curr, issuanceTime: '2026-03-24T18:25:00+00:00' },
        [mockItems[1]?.id]: { productText: prev, issuanceTime: '2026-03-24T10:25:00+00:00' },
    };
    return mockItems;
}

describe('changedParagraphs', () => {
    it('returns paragraphs added/changed in current vs previous', () => {
        const changes = changedParagraphs(PREV, CURR);
        expect(changes.length).toBeGreaterThan(0);
        expect(changes.join(' ')).toMatch(/cold front/i);
    });
    it('returns nothing when the text is identical', () => {
        expect(changedParagraphs(CURR, CURR).length).toBe(0);
    });
    it('ignores short lines and "None." noise', () => {
        const prev = 'Something old here that is reasonably long and descriptive enough.';
        const curr = 'None.\n\n.AVIATION...\n\nVFR.';
        expect(changedParagraphs(prev, curr).length).toBe(0);
    });
});

describe('GET /api/changelog', () => {
    beforeEach(() => {
        coldBudget.reset();
        mockListThrows = false;
        mockListDelay = 0;
        mockItemsByOffice = null;
        listCalls = 0;
        generateCalls = 0;
        mockGenerateText = async () => ({
            text: 'A cold front Thursday brings showers and cooler air.',
            finishReason: 'stop',
        });
    });

    it('dedups concurrent latest-path misses for one office — one list fetch, one model call', async () => {
        // Slow list fetch widens the cold window; before the fix the unused
        // inFlight map let every concurrent miss run its own generateText.
        setScenario({ items: [{ id: `conc-${idCounter++}` }, { id: 'prev-conc' }] });
        mockListDelay = 20;
        const office = 'OKX'; // an office no other test warms, so latestMemo is cold
        const results = await Promise.all(
            Array.from({ length: 5 }, () => {
                const res = createRes();
                return handler(createReq({ query: { office } }), res).then(() => res);
            }),
        );
        expect(listCalls).toBe(1);
        expect(generateCalls).toBe(1);
        for (const res of results) {
            expect(res.statusCode).toBe(200);
            expect(res.body.changelog).toMatch(/cold front/i);
        }
        // exactly one request ran the cold path; the rest piggybacked
        expect(results.filter(r => r.body.cached === false).length).toBe(1);
    });

    it('does not share the cold path across different offices', async () => {
        // Distinct issuances per office so a shared currentId cache can't mask
        // whether both offices independently ran the model.
        const aCur = `otx-${idCounter++}`, aPrev = `otx-prev-${idCounter++}`;
        const bCur = `mpx-${idCounter++}`, bPrev = `mpx-prev-${idCounter++}`;
        mockItemsByOffice = {
            OTX: [{ id: aCur }, { id: aPrev }],
            MPX: [{ id: bCur }, { id: bPrev }],
        };
        mockProducts = {
            [aCur]: { productText: CURR, issuanceTime: 'a1' }, [aPrev]: { productText: PREV, issuanceTime: 'a0' },
            [bCur]: { productText: CURR, issuanceTime: 'b1' }, [bPrev]: { productText: PREV, issuanceTime: 'b0' },
        };
        mockListDelay = 20;
        const [ra, rb] = await Promise.all([
            (async () => { const res = createRes(); await handler(createReq({ query: { office: 'OTX' } }), res); return res; })(),
            (async () => { const res = createRes(); await handler(createReq({ query: { office: 'MPX' } }), res); return res; })(),
        ]);
        // distinct office keys => neither dedups against the other
        expect(listCalls).toBe(2);
        expect(generateCalls).toBe(2);
        expect(ra.statusCode).toBe(200);
        expect(rb.statusCode).toBe(200);
    });

    it('returns 405 for non-GET', async () => {
        const res = createRes();
        await handler(createReq({ method: 'POST', query: { office: 'LOX' } }), res);
        expect(res.statusCode).toBe(405);
    });

    it('returns 400 for an invalid office', async () => {
        const res = createRes();
        await handler(createReq({ query: { office: 'XXX' } }), res);
        expect(res.statusCode).toBe(400);
    });

    it('returns null changelog when there is no previous issuance', async () => {
        mockItems = [{ id: `solo-${idCounter++}` }];
        mockProducts = { [mockItems[0].id]: { productText: CURR, issuanceTime: 'x' } };
        const res = createRes();
        // BUF: own office — the per-office latestMemo makes same-office no-id
        // tests order-coupled otherwise.
        await handler(createReq({ query: { office: 'BUF' } }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.changelog).toBeNull();
    });

    it('summarizes the delta when paragraphs changed', async () => {
        setScenario();
        let aiArgs;
        mockGenerateText = async (args) => {
            aiArgs = args;
            return { text: 'A cold front Thursday brings showers and cooler air.', finishReason: 'stop' };
        };
        const res = createRes();
        await handler(createReq({ query: { office: 'LOX' } }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.changelog).toMatch(/cold front/i);
        const { changes } = JSON.parse(aiArgs.prompt);
        expect(changes[0].before.join(' ')).toContain('dry and mild');
        expect(changes[0].after.join(' ')).toContain('A cold front');
        expect(aiArgs.system).toContain('Never extend a change in one county to the office city');
        // no advice or reassurance the forecaster did not write (Nov 18 2026)
        expect(aiArgs.system).toMatch(/Describe only what the passages say changed/);
        expect(aiArgs.system).toMatch(/never add advice, warnings, calls to action, or reassurance that the forecaster did not write/);
        // the reason is stated neutrally (Nov 18 2026): naming the site, the NWS or a
        // "promise" pushed the section translator to narrate provenance
        expect(aiArgs.system).toMatch(/readers rely on this text containing only what the forecaster wrote/);
        expect(aiArgs.system).not.toMatch(/Plaincast|promise/i);
        expect(res.body.since).toBe('2026-03-24T10:25:00+00:00');
        expect(res.body.cached).toBe(false);
    });

    it('caches by current issuance — second call does not re-run AI', async () => {
        const items = setScenario({ items: [{ id: `cache-${idCounter++}` }, { id: 'prev-x' }] });
        const first = createRes();
        await handler(createReq({ query: { office: 'BOX' } }), first);
        expect(first.body.cached).toBe(false);

        mockGenerateText = async () => { throw new Error('should not be called'); };
        mockItems = items; // same current id
        const second = createRes();
        await handler(createReq({ query: { office: 'BOX' } }), second);
        expect(second.statusCode).toBe(200);
        expect(second.body.cached).toBe(true);
        expect(second.body.changelog).toMatch(/cold front/i);
    });

    it('returns null when the model judges the change trivial (NONE)', async () => {
        setScenario();
        mockGenerateText = async () => ({ text: 'NONE', finishReason: 'stop' });
        const res = createRes();
        await handler(createReq({ query: { office: 'MFL' } }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.changelog).toBeNull();
    });

    it('does not report or cache filtered, truncated or inconclusive answers as quiet', async () => {
        for (const result of [
            { text: '', finishReason: 'content-filter' },
            { text: 'Heavy rain could', finishReason: 'length' },
            { text: 'UNKNOWN', finishReason: 'stop' },
            { text: 'This is a long revision. '.repeat(8), finishReason: 'stop' },
            { text: 'The front could bring 6 inches of rain.', finishReason: 'stop' },
        ]) {
            const [item] = setScenario();
            mockGenerateText = async () => result;
            for (let i = 0; i < 2; i++) {
                const res = createRes();
                await handler(createReq({ query: { office: 'LOX', id: item.id }, headers: { 'x-forwarded-for': '192.0.2.131' } }), res);
                expect(res.body.transient).toBe(true);
                expect(res.body.cached).toBeUndefined();
            }
        }
        expect(generateCalls).toBe(10);
    });

    it('returns null changelog when nothing changed (no AI call)', async () => {
        setScenario({ curr: CURR, prev: CURR });
        mockGenerateText = async () => { throw new Error('should not be called'); };
        const res = createRes();
        await handler(createReq({ query: { office: 'SEW' } }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.changelog).toBeNull();
    });

    it('soft-fails to null (200) when NWS is unreachable', async () => {
        mockListThrows = true;
        const res = createRes();
        await handler(createReq({ query: { office: 'PBZ' } }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.changelog).toBeNull();
    });
});

// ── Shared store (api/_shared-cache.js), Nov 2026 ──
// Replaces the page self-fetch + peek mode. The store mirrors exactly what
// the in-memory cache keeps, keyed by office + the pair's CURRENT issuance;
// the page functions read the same entry for their boot data. Each test uses
// an office no other test warms (the per-office latestMemo would answer
// first otherwise).
describe('GET /api/changelog — shared store', () => {
    let backend;
    beforeEach(() => {
        coldBudget.reset();
        mockListThrows = false;
        mockListDelay = 0;
        mockItemsByOffice = null;
        generateCalls = 0;
        productCalls = 0;
        backend = memoryBackend();
        __setSharedCacheBackendForTests(backend);
        mockGenerateText = async () => ({ text: 'A cold front Thursday brings showers and cooler air.', finishReason: 'stop' });
    });

    it('serves a verdict another instance stored: no product fetch, no model call', async () => {
        const items = setScenario({ items: [{ id: `sh-${idCounter++}` }, { id: 'prev-sh' }] });
        backend.seed(changelogKey('TBW', items[0].id), {
            office: 'TBW', id: items[0].id, changelog: 'Rain chances rose for Friday.',
            since: '2026-03-24T10:25:00+00:00', updated: '2026-03-24T18:25:00+00:00',
        });
        mockGenerateText = async () => { throw new Error('re-billed: another instance already summarized this'); };
        const res = createRes();
        await handler(createReq({ query: { office: 'TBW' } }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({
            changelog: 'Rain chances rose for Friday.', since: '2026-03-24T10:25:00+00:00',
            updated: '2026-03-24T18:25:00+00:00', cached: true,
        });
        expect(res.headers['cache-control']).toBe('public, s-maxage=900, stale-while-revalidate=3600');
        expect(generateCalls).toBe(0);
        expect(productCalls).toBe(0);
    });

    it('serves a stored "trivial change" verdict (null) the same way', async () => {
        const mid = `sh-mid-${idCounter++}`;
        mockItems = [{ id: `sh-new-${idCounter++}` }, { id: mid }, { id: `sh-old-${idCounter++}` }];
        backend.seed(changelogKey('JAX', mid), { office: 'JAX', id: mid, changelog: null, since: 'b0', updated: 'b1', trivial: true });
        mockGenerateText = async () => { throw new Error('should not be called'); };
        const res = createRes();
        await handler(createReq({ query: { office: 'JAX', id: mid } }), res);
        expect(res.body).toEqual({ changelog: null, since: 'b0', updated: 'b1', cached: true });
        expect(res.headers['cache-control']).toBe('public, s-maxage=86400, stale-while-revalidate=604800');
        expect(generateCalls).toBe(0);
    });

    it('writes the model verdict, keyed by office + current issuance, with a 7-day TTL', async () => {
        const items = setScenario({ items: [{ id: `wr-${idCounter++}` }, { id: 'prev-wr' }] });
        const res = createRes();
        await handler(createReq({ query: { office: 'HGX' } }), res);
        expect(res.body.cached).toBe(false);
        const key = changelogKey('HGX', items[0].id);
        expect(backend.writes).toEqual([{ key, options: { tags: ['cl'], ttl: CHANGELOG_TTL } }]);
        expect(backend.peek(key)).toEqual({
            office: 'HGX', id: items[0].id, changelog: 'A cold front Thursday brings showers and cooler air.',
            since: '2026-03-24T10:25:00+00:00', updated: '2026-03-24T18:25:00+00:00',
        });
    });

    it('writes the "trivial" and "nothing changed" verdicts too (both are cached in memory)', async () => {
        let items = setScenario({ items: [{ id: `tv-${idCounter++}` }, { id: 'prev-tv' }] });
        mockGenerateText = async () => ({ text: 'NONE', finishReason: 'stop' });
        await handler(createReq({ query: { office: 'EWX' } }), createRes());
        expect(backend.peek(changelogKey('EWX', items[0].id))).toEqual({
            office: 'EWX', id: items[0].id, changelog: null,
            since: '2026-03-24T10:25:00+00:00', updated: '2026-03-24T18:25:00+00:00', trivial: true,
        });

        items = setScenario({ curr: CURR, prev: CURR, items: [{ id: `nc-${idCounter++}` }, { id: 'prev-nc' }] });
        await handler(createReq({ query: { office: 'ABQ' } }), createRes());
        expect(backend.peek(changelogKey('ABQ', items[0].id))).toEqual({
            office: 'ABQ', id: items[0].id, changelog: null,
            since: '2026-03-24T10:25:00+00:00', updated: '2026-03-24T18:25:00+00:00',
        });
    });

    it('never writes a transient failure (empty model output, NWS down, no predecessor)', async () => {
        setScenario({ items: [{ id: `tr-${idCounter++}` }, { id: 'prev-tr' }] });
        mockGenerateText = async () => ({ text: '   ', finishReason: 'stop' });
        const empty = createRes();
        await handler(createReq({ query: { office: 'PSR' } }), empty);
        expect(empty.body.transient).toBe(true);

        mockListThrows = true;
        await handler(createReq({ query: { office: 'FFC' } }), createRes());
        mockListThrows = false;

        mockItems = [{ id: `solo-sh-${idCounter++}` }];
        await handler(createReq({ query: { office: 'GJT' } }), createRes());

        expect(backend.writes).toEqual([]);
    });

    it('ignores an entry for another office or issuance, or with a malformed verdict', async () => {
        for (const [office, bogus] of [
            ['BMX', (id) => ({ office: 'LOX', id, changelog: 'Wrong office.' })],
            ['OHX', () => ({ office: 'OHX', id: 'some-other-id', changelog: 'Wrong pair.' })],
            ['MRX', (id) => ({ office: 'MRX', id, changelog: 42 })],
        ]) {
            const items = setScenario({ items: [{ id: `bg-${idCounter++}` }, { id: 'prev-bg' }] });
            backend.seed(changelogKey(office, items[0].id), bogus(items[0].id));
            const before = generateCalls;
            const res = createRes();
            await handler(createReq({ query: { office } }), res);
            expect(res.body.cached).toBe(false);
            expect(res.body.changelog).toMatch(/cold front/i);
            expect(generateCalls).toBe(before + 1);
        }
    });
});

describe('GET /api/changelog?id= (pinned issuance for the timeline)', () => {
    beforeEach(() => {
        coldBudget.reset();
        mockListThrows = false;
        mockGenerateText = async () => ({
            text: 'Snow chances faded from the Tuesday forecast.',
            finishReason: 'stop',
        });
    });

    it('diffs the pinned issuance against its predecessor, not the latest pair', async () => {
        const mid = `mid-${idCounter++}`;
        const old = `old-${idCounter++}`;
        mockItems = [{ id: `new-${idCounter++}` }, { id: mid }, { id: old }];
        mockProducts = {
            [mockItems[0].id]: { productText: CURR, issuanceTime: '2026-03-25T00:25:00+00:00' },
            [mid]: { productText: CURR, issuanceTime: '2026-03-24T18:25:00+00:00' },
            [old]: { productText: PREV, issuanceTime: '2026-03-24T10:25:00+00:00' },
        };
        const res = createRes();
        await handler(createReq({ query: { office: 'LOX', id: mid } }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.changelog).toMatch(/snow chances/i);
        // since/updated must belong to the pinned pair
        expect(res.body.since).toBe('2026-03-24T10:25:00+00:00');
        expect(res.body.updated).toBe('2026-03-24T18:25:00+00:00');
    });

    it('serves non-latest pairs with a long CDN cache window', async () => {
        const mid = `mid-${idCounter++}`;
        mockItems = [{ id: `new-${idCounter++}` }, { id: mid }, { id: `old-${idCounter++}` }];
        mockProducts = {
            [mockItems[0].id]: { productText: CURR, issuanceTime: 'a' },
            [mid]: { productText: CURR, issuanceTime: 'b' },
            [mockItems[2].id]: { productText: PREV, issuanceTime: 'c' },
        };
        const res = createRes();
        await handler(createReq({ query: { office: 'LOX', id: mid } }), res);
        expect(res.statusCode).toBe(200);
        expect(res.headers['cache-control']).toContain('s-maxage=86400');
    });

    it('returns null for an unknown id without calling AI', async () => {
        setScenario();
        mockGenerateText = async () => { throw new Error('should not be called'); };
        const res = createRes();
        await handler(createReq({ query: { office: 'LOX', id: 'does-not-exist' } }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.changelog).toBeNull();
    });

    it('returns null for the oldest retained issuance (nothing to diff against)', async () => {
        const items = setScenario();
        mockGenerateText = async () => { throw new Error('should not be called'); };
        const res = createRes();
        await handler(createReq({ query: { office: 'LOX', id: items[1].id } }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.changelog).toBeNull();
    });

    it('rejects malformed ids', async () => {
        setScenario();
        const res = createRes();
        await handler(createReq({ query: { office: 'LOX', id: '<script>alert(1)</script>' } }), res);
        expect(res.statusCode).toBe(400);
    });
});

describe('GET /api/changelog — repeated query param', () => {
    it('answers ?office=A&office=B (an array) with a 400, not a crash', async () => {
        const res = createRes();
        await handler(createReq({ query: { office: ['LOX', 'OKX'] } }), res);
        expect(res.statusCode).toBe(400);
        expect(res.body.code).toBe('invalid_office');
    });
});

describe('GET /api/changelog — Sep 28 2026 audit hardening', () => {
    beforeEach(() => {
        coldBudget.reset();
        mockListThrows = false;
        mockListDelay = 0;
        mockItemsByOffice = null;
        generateCalls = 0;
        mockGenerateText = async () => ({ text: 'A cold front Thursday brings showers and cooler air.', finishReason: 'stop' });
    });

    it('400s (unknown_param, no-store) on junk query params — no list fetch, no model call', async () => {
        setScenario();
        listCalls = 0;
        const res = createRes();
        await handler(createReq({ query: { office: 'SEW', _: '123' } }), res);
        expect(res.statusCode).toBe(400);
        expect(res.body.code).toBe('unknown_param');
        expect(res.headers['cache-control']).toBe('no-store');
        expect(listCalls).toBe(0);
        expect(generateCalls).toBe(0);
    });

    it('accepts exactly the params the client sends (office, id)', async () => {
        const items = setScenario();
        const res = createRes();
        await handler(createReq({ query: { office: 'SEW', id: items[0].id } }), res);
        expect(res.statusCode).toBe(200);
    });

    it('503s (over_capacity) past the instance-wide cold budget — not a cached soft-fail 200', async () => {
        const offices = ['LOX', 'SGX', 'MTR', 'STO', 'EKA', 'SEW', 'PQR', 'MFR', 'OKX', 'BOX'];
        // 60 cold pinned pairs (distinct ids) exhaust the budget.
        for (let i = 0; i < 60; i++) {
            const items = setScenario();
            const r = createRes();
            // Rotating IPs: exactly the caller a per-IP limit can't stop.
            await handler(createReq({ query: { office: offices[i % offices.length], id: items[0].id }, headers: { 'x-forwarded-for': `198.18.0.${i}` } }), r);
            expect(r.statusCode).toBe(200);
        }
        expect(generateCalls).toBe(60);
        const items = setScenario();
        const res = createRes();
        await handler(createReq({ query: { office: 'LOX', id: items[0].id }, headers: { 'x-forwarded-for': '198.18.1.1' } }), res);
        expect(res.statusCode).toBe(503);
        expect(res.body.code).toBe('over_capacity');
        expect(res.headers['cache-control']).toBe('no-store');
        expect(generateCalls).toBe(60);
    });
});
