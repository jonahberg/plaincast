import { describe, it, expect, mock, beforeEach, afterEach } from 'bun:test';
import { readFileSync } from 'node:fs';
import { memoryBackend } from './shared-cache-backend.js';

let mockGenerateText = async () => ({ text: 'translated', finishReason: 'stop' });
mock.module('ai', () => ({ generateText: (...args) => mockGenerateText(...args) }));

const AFD_TEXT = `000
FXUS66 KLOX 241825
AFDLOX

Area Forecast Discussion
National Weather Service Los Angeles/Oxnard CA

.SYNOPSIS...A dry pattern holds through the weekend with highs in the low 80s across the valleys and mountains through Tuesday afternoon, then a slow cooling trend arrives midweek.

&&

.SHORT TERM...Dry conditions continue tonight with patchy fog developing along the coast after midnight and clearing by mid morning across the region, with light winds and calm seas.

&&

.AVIATION...VFR conditions expected through the period at all terminals with light onshore flow during the afternoon hours each day, and no significant weather is expected.

&&

.LOX WATCHES/WARNINGS/ADVISORIES...None.

$$`;

let mockList = [];
let mockProductText = null; // override AFD_TEXT per test
let mockIssuanceTime = '2026-03-24T18:25:00+00:00';
let mockListThrows = false;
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
    fetchAFDList: async () => { if (mockListThrows) throw new Error('NWS down'); return mockList; },
    fetchAFDProduct: async () => ({ productText: mockProductText || AFD_TEXT, issuanceTime: mockIssuanceTime }),
    productUrlFromItem: (item) => item?.id || null,
}));

// Hermetic: the real _snapshots.js is env-gated Vercel Blob — a provisioned
// environment (BLOB_READ_WRITE_TOKEN) must never make unit tests do live I/O.
let mockSnapshots = {};
let snapshotWrites = 0;
mock.module('../api/_snapshots.js', () => ({
    getSnapshot: async (office, id) => mockSnapshots[`${office}|${id}`] || null,
    putSnapshot: async (office, id, payload) => { snapshotWrites++; mockSnapshots[`${office}|${id}`] = payload; return true; },
}));

const { default: handler, coldBudget } = await import('../api/translate-issuance.js');
const { __setSharedCacheBackendForTests, translationKey, TRANSLATION_TTL } = await import('../api/_shared-cache.js');

// The shared store is module state shared by every test file: always reset.
afterEach(() => __setSharedCacheBackendForTests(null));

function createRes() {
    return {
        statusCode: 200, headers: {}, body: null, ended: false,
        setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
        getHeader(k) { return this.headers[k.toLowerCase()]; }, // real Node res has it; sendError keeps a set Cache-Control
        status(c) { this.statusCode = c; return this; },
        json(d) { this.body = d; this.ended = true; return this; },
        end() { this.ended = true; return this; },
    };
}

let ipCounter = 0;
function uniqueIp() {
    ipCounter += 1;
    return `10.99.${Math.floor(ipCounter / 255)}.${ipCounter % 255}`;
}

const createReq = (query = {}, ip) => ({
    method: 'GET',
    query,
    headers: { 'x-forwarded-for': ip || uniqueIp() },
    socket: { remoteAddress: '127.0.0.1' },
});

let idCounter = 0;
function freshId() { return `prod-${idCounter++}`; }

describe('GET /api/translate-issuance', () => {
    beforeEach(() => {
        mockListThrows = false;
        mockProductText = null;
        mockIssuanceTime = '2026-03-24T18:25:00+00:00';
        coldBudget.reset();
        mockGenerateText = async () => ({ text: 'plain english here', finishReason: 'stop' });
    });

    it('rejects non-GET, bad office, and malformed ids', async () => {
        let res = createRes();
        await handler({ ...createReq({ office: 'LOX', id: 'x' }), method: 'POST' }, res);
        expect(res.statusCode).toBe(405);

        res = createRes();
        await handler(createReq({ office: 'XXX', id: 'abc' }), res);
        expect(res.statusCode).toBe(400);

        res = createRes();
        await handler(createReq({ office: 'LOX' }), res);
        expect(res.statusCode).toBe(400);

        res = createRes();
        await handler(createReq({ office: 'LOX', id: '<bad>' }), res);
        expect(res.statusCode).toBe(400);
    });

    it('404s for an id that is not a retained issuance (unforgeable input)', async () => {
        mockList = [{ id: freshId() }];
        const res = createRes();
        await handler(createReq({ office: 'LOX', id: 'not-in-list' }), res);
        expect(res.statusCode).toBe(404);
    });

    it('restores an aged-out edition without re-writing its durable copy', async () => {
        const id = freshId();
        mockSnapshots[`LOX|${id}`] = {
            office: 'LOX', id, productText: AFD_TEXT, issuanceTime: mockIssuanceTime,
            complete: true, sections: { Synopsis: 'Saved summary.' },
        };
        mockListThrows = true;
        snapshotWrites = 0;
        const res = createRes();
        await handler(createReq({ office: 'LOX', id }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.cached).toBe(true);
        expect(res.body.sections.Synopsis).toBe('Saved summary.');
        expect(snapshotWrites).toBe(0);
    });

    it('does not promote a partial, mismatched or textless snapshot into the shared store', async () => {
        mockList = [];
        const backend = memoryBackend();
        __setSharedCacheBackendForTests(backend);
        for (const invalid of [{ complete: false }, { office: 'LOT' }, { id: 'other' }, { productText: '' }]) {
            const id = freshId();
            mockSnapshots[`LOX|${id}`] = {
                office: 'LOX', id, productText: AFD_TEXT, complete: true,
                sections: { Synopsis: 'Bad data.' }, ...invalid,
            };
            const res = createRes();
            await handler(createReq({ office: 'LOX', id }), res);
            expect(res.statusCode).toBe(404);
        }
        expect(backend.writes).toHaveLength(0);
    });

    it('translates every narrative section once, keyed like the client parser', async () => {
        const id = freshId();
        mockList = [{ id }];
        const res = createRes();
        await handler(createReq({ office: 'LOX', id }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.issuanceTime).toBe('2026-03-24T18:25:00+00:00');
        expect(Object.keys(res.body.sections)).toContain('Synopsis');
        expect(Object.keys(res.body.sections)).toContain('Short Term');
        expect(Object.keys(res.body.sections)).toContain('Aviation');
        // Alerts are never AI-translated (live alerts API owns that surface)
        expect(Object.keys(res.body.sections)).not.toContain('Active Alerts');
        expect(res.body.cached).toBe(false);
        expect(res.headers['cache-control']).toContain('s-maxage=86400');
    });

    it('generates the brief inside one section request and reuses it for an aviation-only update', async () => {
        const brief = {
            headline: 'Dry weather into the weekend',
            summary: 'Patchy fog may develop along the coast after midnight.',
            watch: '',
        };
        const evidence = [
            'A dry pattern holds through the weekend',
            'patchy fog developing along the coast after midnight',
        ];
        const backend = memoryBackend();
        __setSharedCacheBackendForTests(backend);
        const previous = process.env.PLAINCAST_PRETRANSLATE;
        process.env.PLAINCAST_PRETRANSLATE = '1';
        try {
            const calls = [];
            mockGenerateText = async args => {
                calls.push(args);
                const text = args.system.includes('Section name for context: Synopsis')
                    ? JSON.stringify({ translation: 'Dry through the weekend.', brief: { ...brief, evidence } })
                    : 'Plain weather.';
                return { text, finishReason: 'stop' };
            };
            const load = async () => {
                const id = freshId();
                mockList = [{ id }];
                const res = createRes();
                await handler(createReq({ office: 'LOX', id }), res);
                expect(res.statusCode).toBe(200);
                expect(res.body.brief).toEqual(brief);
                expect(res.body.sections.Synopsis).toBe('Dry through the weekend.');
                expect(backend.peek(translationKey('LOX', id)).brief).toEqual(brief);
                expect(mockSnapshots[`LOX|${id}`].brief).toEqual(brief);
            };
            await load();
            expect(calls).toHaveLength(3);
            expect(calls.filter(c => c.system.includes('"evidence"'))).toHaveLength(1);
            expect(calls[0].prompt).toContain('patchy fog');
            expect(calls[0].prompt).not.toContain('VFR');
            mockProductText = AFD_TEXT.replace('VFR conditions', 'MVFR conditions');
            mockIssuanceTime = '2026-03-24T20:30:00+00:00';
            await load();
            expect(calls).toHaveLength(4);
            expect(calls[3].system).toContain('Section name for context: Aviation');
        } finally {
            if (previous === undefined) delete process.env.PLAINCAST_PRETRANSLATE;
            else process.env.PLAINCAST_PRETRANSLATE = previous;
        }
    });

    it('serves the second request from cache without touching the model', async () => {
        const id = freshId();
        mockList = [{ id }];
        const first = createRes();
        await handler(createReq({ office: 'LOX', id }), first);
        expect(first.body.cached).toBe(false);

        mockGenerateText = async () => { throw new Error('re-billed: cache miss'); };
        const second = createRes();
        await handler(createReq({ office: 'LOX', id }), second);
        expect(second.statusCode).toBe(200);
        expect(second.body.cached).toBe(true);
        expect(second.body.sections.Synopsis).toBeTruthy();
    });

    // ── Shared store (api/_shared-cache.js), Nov 2026 ──
    // Replaces the page self-fetch + peek mode: the page functions read the
    // store directly, so this endpoint has no read-only mode of its own.
    it('serves a shared-store hit like an in-memory hit: no model call, no NWS fetch', async () => {
        const backend = memoryBackend();
        __setSharedCacheBackendForTests(backend);
        const id = freshId(); // never seen by this instance: a cold instance
        backend.seed(translationKey('LOX', id), {
            office: 'LOX', id, issuanceTime: '2026-03-24T18:25:00+00:00', productText: AFD_TEXT,
            sections: { Synopsis: 'Dry and warm.', 'Short Term': 'Patchy fog.' }, complete: true,
        });
        mockListThrows = true; // any NWS fetch would throw
        mockGenerateText = async () => { throw new Error('re-billed: another instance already translated this'); };
        const res = createRes();
        await handler(createReq({ office: 'LOX', id }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({
            office: 'LOX', id, issuanceTime: '2026-03-24T18:25:00+00:00', productText: AFD_TEXT,
            sections: { Synopsis: 'Dry and warm.', 'Short Term': 'Patchy fog.' }, complete: true, cached: true,
        });
        expect(res.headers['cache-control']).toBe('public, s-maxage=86400, stale-while-revalidate=2592000');

        // It is now in this instance's memory too: the store is not read again.
        backend.store.clear();
        const again = createRes();
        await handler(createReq({ office: 'LOX', id }), again);
        expect(again.body.sections.Synopsis).toBe('Dry and warm.');
        expect(backend.reads).toEqual([translationKey('LOX', id)]);
    });

    it('writes a complete run to the shared store (7-day TTL); a second instance is served from it', async () => {
        const backend = memoryBackend();
        __setSharedCacheBackendForTests(backend);
        const id = freshId();
        mockList = [{ id }];
        const first = createRes();
        await handler(createReq({ office: 'LOX', id }), first);
        expect(first.body.complete).toBe(true);
        const key = translationKey('LOX', id);
        expect(backend.writes).toEqual([{ key, options: { tags: ['ti'], ttl: TRANSLATION_TTL } }]);
        const stored = backend.peek(key);
        expect(stored).toEqual({ ...first.body, cached: undefined, complete: true });

        // "Another instance": the module has no reset hook for its memory, so
        // a fresh id seeded with the stored value stands in for an instance
        // whose memory is empty.
        const id2 = freshId();
        backend.seed(translationKey('LOX', id2), { ...stored, id: id2 });
        mockGenerateText = async () => { throw new Error('re-billed: cache miss'); };
        mockListThrows = true;
        const second = createRes();
        await handler(createReq({ office: 'LOX', id: id2 }), second);
        expect(second.statusCode).toBe(200);
        expect(second.body.cached).toBe(true);
        expect(second.body.sections).toEqual(first.body.sections);
    });

    it('never writes a partial or failed result to the shared store', async () => {
        const backend = memoryBackend();
        __setSharedCacheBackendForTests(backend);
        let id = freshId();
        mockList = [{ id }];
        mockGenerateText = async (args) => {
            if (args.system.includes('Section name for context: Aviation')) throw new Error('hiccup');
            return { text: 'ok', finishReason: 'stop' };
        };
        const partial = createRes();
        await handler(createReq({ office: 'LOX', id }), partial);
        expect(partial.body.complete).toBe(false);

        id = freshId();
        mockList = [{ id }];
        mockGenerateText = async () => { throw new Error('gateway down'); };
        const failed = createRes();
        await handler(createReq({ office: 'LOX', id }), failed);
        expect(failed.statusCode).toBe(502);

        expect(backend.writes).toEqual([]);
        expect(backend.store.size).toBe(0);
    });

    it('ignores a shared entry that is partial, or for another office or id, and translates', async () => {
        const backend = memoryBackend();
        __setSharedCacheBackendForTests(backend);
        for (const bogus of [
            (id) => ({ office: 'LOX', id, sections: { Synopsis: 'half' }, complete: false }),
            (id) => ({ office: 'LOX', id: 'some-other-id', sections: { Synopsis: 'x' }, complete: true }),
            (id) => ({ office: 'OKX', id, sections: { Synopsis: 'x' }, complete: true }),
            (id) => ({ office: 'LOX', id, sections: { Synopsis: 42 }, complete: true }),
        ]) {
            const id = freshId();
            mockList = [{ id }];
            backend.seed(translationKey('LOX', id), bogus(id));
            let calls = 0;
            mockGenerateText = async () => { calls++; return { text: 'fresh', finishReason: 'stop' }; };
            const res = createRes();
            await handler(createReq({ office: 'LOX', id }), res);
            expect(res.statusCode).toBe(200);
            expect(res.body.cached).toBe(false);
            expect(res.body.sections.Synopsis).toBe('fresh');
            expect(calls).toBeGreaterThan(0);
        }
    });

    it('a store that throws is a miss, never an error', async () => {
        __setSharedCacheBackendForTests({
            get: async () => { throw new Error('store down'); },
            set: async () => { throw new Error('store down'); },
        });
        const id = freshId();
        mockList = [{ id }];
        const res = createRes();
        await handler(createReq({ office: 'LOX', id }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.complete).toBe(true);
        expect(res.headers['cache-control']).toContain('s-maxage=86400');
    });

    it('tolerates individual section failures (missing key, others intact)', async () => {
        const id = freshId();
        mockList = [{ id }];
        mockGenerateText = async (args) => {
            if (args.system.includes('Section name for context: Aviation')) {
                throw new Error('model hiccup');
            }
            return { text: 'ok', finishReason: 'stop' };
        };
        const res = createRes();
        await handler(createReq({ office: 'LOX', id }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.sections.Synopsis).toBeTruthy();
        expect(res.body.sections.Aviation).toBeUndefined();
    });

    it('returns 502 when every section fails so the client falls back to POST', async () => {
        const id = freshId();
        mockList = [{ id }];
        mockGenerateText = async () => { throw new Error('gateway down'); };
        const res = createRes();
        await handler(createReq({ office: 'LOX', id }), res);
        expect(res.statusCode).toBe(502);
    });

    it('does not freeze partial translations: short cache, no snapshot, retry heals', async () => {
        const id = freshId();
        mockList = [{ id }];
        mockSnapshots = {};
        let call = 0;
        mockGenerateText = async (args) => {
            call++;
            if (args.system.includes('Section name for context: Aviation')) throw new Error('hiccup');
            return { text: 'ok', finishReason: 'stop' };
        };
        const first = createRes();
        await handler(createReq({ office: 'LOX', id }), first);
        expect(first.statusCode).toBe(200);
        expect(first.body.complete).toBe(false);
        expect(first.headers['cache-control']).toContain('s-maxage=300');
        expect(Object.keys(mockSnapshots).length).toBe(0); // partial never snapshotted

        // Retry with the model healthy again: full result, long cache, snapshot
        mockGenerateText = async () => ({ text: 'ok', finishReason: 'stop' });
        const second = createRes();
        await handler(createReq({ office: 'LOX', id }), second);
        expect(second.body.cached).toBe(false); // partial was NOT cached
        expect(second.body.complete).toBe(true);
        expect(second.headers['cache-control']).toContain('s-maxage=86400');
        expect(Object.keys(mockSnapshots).length).toBe(1);
    });

    it('deduplicates concurrent cold requests into one model fan-out', async () => {
        const id = freshId();
        mockList = [{ id }];
        let modelCalls = 0;
        mockGenerateText = async () => {
            modelCalls++;
            await new Promise(r => setTimeout(r, 20));
            return { text: 'ok', finishReason: 'stop' };
        };
        const resA = createRes();
        const resB = createRes();
        await Promise.all([
            handler(createReq({ office: 'LOX', id }), resA),
            handler(createReq({ office: 'LOX', id }), resB),
        ]);
        expect(resA.statusCode).toBe(200);
        expect(resB.statusCode).toBe(200);
        // one fan-out (sections in the fixture), not two
        expect(modelCalls).toBeLessThanOrEqual(4);
        expect([resA.body.cached, resB.body.cached]).toContain(true);
    });

    it('rate limits per IP below the single-section endpoint budget', async () => {
        const ip = uniqueIp();
        const id = freshId();
        mockList = [{ id }];
        let last = 0;
        for (let i = 0; i < 7; i++) {
            const res = createRes();
            await handler(createReq({ office: 'LOX', id }, ip), res);
            last = res.statusCode;
        }
        expect(last).toBe(429);
    });
});

describe('GET /api/translate-issuance — repeated query param', () => {
    it('answers ?office=A&office=B (an array) with a 400, not a crash', async () => {
        const res = createRes();
        await handler(createReq({ office: ['LOX', 'OKX'], id: freshId() }), res);
        expect(res.statusCode).toBe(400);
        expect(res.body.code).toBe('invalid_office');
    });
});

describe('GET /api/translate-issuance — Sep 28 2026 audit hardening', () => {
    beforeEach(() => {
        mockListThrows = false;
        mockProductText = null;
        mockIssuanceTime = '2026-03-24T18:25:00+00:00';
        coldBudget.reset();
        mockGenerateText = async () => ({ text: 'plain english here', finishReason: 'stop' });
    });

    it('400s (unknown_param) on a junk query param — a CDN cache-bust lever', async () => {
        const id = freshId();
        mockList = [{ id }];
        let calls = 0;
        mockGenerateText = async () => { calls++; return { text: 'x', finishReason: 'stop' }; };
        const res = createRes();
        await handler(createReq({ office: 'LOX', id, v: '2' }), res);
        expect(res.statusCode).toBe(400);
        expect(res.body.code).toBe('unknown_param');
        expect(res.body.allowed).toEqual(['office', 'id']);
        expect(calls).toBe(0);
    });

    it('allows the defensive `path` rewrite capture', async () => {
        const id = freshId();
        mockList = [{ id }];
        const res = createRes();
        await handler(createReq({ office: 'LOX', id, path: 'translate-issuance' }), res);
        expect(res.statusCode).toBe(200);
    });

    it('routes thrown failures through sendError (code + hint), keeping the error strings', async () => {
        mockList = [{ id: freshId() }];
        let res = createRes();
        await handler(createReq({ office: 'LOX', id: 'not-in-list' }), res);
        expect(res.statusCode).toBe(404);
        expect(res.body.error).toBe('Unknown edition');
        expect(res.body.code).toBe('invalid_id');
        expect(res.body.hint).toBeTruthy();
        expect(res.headers['cache-control']).toBe('public, s-maxage=60');

        const id = freshId();
        mockList = [{ id }];
        mockGenerateText = async () => { throw new Error('model down'); };
        res = createRes();
        await handler(createReq({ office: 'LOX', id }), res);
        expect(res.statusCode).toBe(502);
        expect(res.body.error).toBe('Translation unavailable');
        expect(res.body.code).toBe('upstream_error');
    });

    it('charges every section of a cold issuance to the instance budget; 503 over_capacity when spent', async () => {
        // AFD_TEXT has 3 translatable sections → 20 cold issuances = 60 calls.
        for (let i = 0; i < 20; i++) {
            const id = freshId();
            mockList = [{ id }];
            const r = createRes();
            await handler(createReq({ office: 'LOX', id }), r);
            expect(r.statusCode).toBe(200);
        }
        const id = freshId();
        mockList = [{ id }];
        const res = createRes();
        await handler(createReq({ office: 'LOX', id }), res);
        expect(res.statusCode).toBe(503);
        expect(res.body.code).toBe('over_capacity');
        expect(res.headers['cache-control']).toBe('no-store');
    });

    it('annotates Zulu times through the same annotateZuluTimes path as /api/translate', async () => {
        const id = freshId();
        mockList = [{ id }];
        mockIssuanceTime = '2026-09-28T11:36:00+00:00';
        mockProductText = `000
FXUS63 KLOT 281136
AFDLOT

.AVIATION /12Z TAFS/...
Showers expand across the Chicago metro area in the 6-9Z timeframe with MVFR ceilings through 15Z.
VFR returns by afternoon as the showers move east and the winds turn westerly behind the front.

$$`;
        const prompts = [];
        mockGenerateText = async (args) => { prompts.push(args.prompt); return { text: 'ok', finishReason: 'stop' }; };
        const res = createRes();
        await handler(createReq({ office: 'LOT', id }), res);
        expect(res.statusCode).toBe(200);
        expect(prompts.join('\n')).toContain('6-9Z (1-4 AM CDT)'); // bare token: clock only (Nov 18 2026)
        expect(prompts.join('\n')).toContain('15Z (10 AM CDT)');
    });
});

// ── Nov 11 2026 trust fixes: the real LOX AFD issued 2026-11-12T04:55Z ──
// Every LOX section opens with a forecaster stamp ("11/220 PM." = day 11,
// 2:20 PM); production read it as a date ("Sunday, November 22") and leaked an
// aside about the source text. Shared helpers from translate.js fix both
// endpoints: the stamp leaves the prompt, the output is guarded before caching.
describe('GET /api/translate-issuance — header stamp + output guard (Nov 11 2026)', () => {
    const LOX_NOV11 = JSON.parse(readFileSync(new URL('./fixtures/afd/live-2026-11-11/LOX.json', import.meta.url), 'utf8'));
    const BAD = 'Sunday, November 22 should be a pleasant day as a small ridge of high pressure builds over the area, bringing **highs in the mid 60s to lower 70s**, which is very close to typical for this time of year. Note that the source text reads "11/220 PM," which appears to be the issuance time, and the forecast days are counted from Sunday.\n\nAnother storm system is expected to arrive **Monday**.';
    const CLEAN = 'A **significant cooling trend** begins **Thursday**.\n\nRain is likely **Thursday night**.';

    beforeEach(() => {
        mockListThrows = false;
        mockProductText = LOX_NOV11.productText;
        mockIssuanceTime = LOX_NOV11.issuanceTime;
        mockSnapshots = {};
        coldBudget.reset();
    });

    it('strips stamps from every prompt and caches/snapshots the sanitized Long Term', async () => {
        const id = freshId();
        mockList = [{ id }];
        const prompts = {};
        mockGenerateText = async (args) => {
            const key = /Section name for context: (.+)/.exec(args.system)[1];
            prompts[key] = args.prompt;
            return { text: key === 'Long Term' ? BAD : CLEAN, finishReason: 'stop' };
        };
        const res = createRes();
        await handler(createReq({ office: 'LOX', id }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.complete).toBe(true);

        expect(prompts['Long Term'].startsWith('Sunday should be a pleasant day')).toBe(true);
        expect(Object.keys(prompts).length).toBeGreaterThanOrEqual(5);
        // no section prompt opens with an AM/PM header stamp
        for (const prompt of Object.values(prompts)) expect(prompt).not.toMatch(/^\s*\d{1,2}\/\d{3,4}\s*(?:AM|PM)/i);
        expect(Object.values(prompts).join('\n')).not.toMatch(/\d{1,2}\/\d{3,4} (?:AM|PM)\./);

        const lt = res.body.sections['Long Term'];
        expect(lt).not.toContain('November 22');
        expect(lt).not.toContain('source text');
        expect(lt).toContain('Sunday should be a pleasant day');
        expect(lt).toContain('Another storm system is expected to arrive **Monday**.');
        expect(res.body.sections.Synopsis).toBe(CLEAN); // clean output untouched
        // productText (the facsimile column) is NOT stripped
        expect(res.body.productText).toContain('.LONG TERM (SUN-WED)...11/220 PM.');

        // The durable snapshot and the in-memory cache both hold the sanitized text.
        expect(mockSnapshots[`LOX|${id}`].sections['Long Term']).toBe(lt);
        mockGenerateText = async () => { throw new Error('re-billed: cache miss'); };
        const again = createRes();
        await handler(createReq({ office: 'LOX', id }), again);
        expect(again.body.cached).toBe(true);
        expect(again.body.sections['Long Term']).toBe(lt);
    });
});
