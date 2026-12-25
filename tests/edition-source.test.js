import { describe, expect, it } from 'bun:test';
import home from '../api/home.js';
import office, { buildSsrHtml, sectionParagraphs, withDateModified } from '../api/office-page.js';
import { formatIssued, isoInstant, nwsProductUrl } from '../api/_edition-source.js';
import { __setSharedCacheBackendForTests, editionKey, pollStateKey } from '../api/_shared-cache.js';
import { AI_FOR_AGENTS, STORE_RENDER } from '../api/_store.js';
import { memoryBackend, recordFetches } from './shared-cache-backend.js';
import mkx from './fixtures/afd/live-2026-09-28/MKX.json';

const source = 'https://api.weather.gov/products/' + mkx.id;

describe('forecast sources and excerpts', () => {
    it('cites the displayed NWS product and exact instant in both formats without AI', async () => {
        const backend = memoryBackend();
        const env = { [AI_FOR_AGENTS]: process.env[AI_FOR_AGENTS], [STORE_RENDER]: process.env[STORE_RENDER] };
        const fetches = recordFetches();
        try {
            process.env[AI_FOR_AGENTS] = '0';
            process.env[STORE_RENDER] = '1';
            __setSharedCacheBackendForTests(backend);
            backend.seed(editionKey('MKX'), { v: 1, office: 'MKX', current: mkx });
            backend.seed(pollStateKey(), {
                v: 1, at: new Date().toISOString(),
                offices: { MKX: { id: mkx.id, purge: { id: mkx.id } } },
            });
            for (const [handler, query] of [[home, { office: 'MKX' }], [office, { code: 'MKX', edition: 'other' }]]) {
                const get = accept => handler({ method: 'GET', query, headers: { accept } }, {
                    setHeader() {},
                    status(code) { expect(code).toBe(200); return this; },
                    send(body) { return body; },
                });
                const html = await get('text/html');
                const md = await get('text/markdown');
                expect(html).toContain('href="' + source + '"');
                expect(html).toContain('<time datetime="' + mkx.issuanceTime + '">');
                expect(md).toContain('](' + source + ')');
                expect(md).toContain('(' + mkx.issuanceTime + ')');
                expect(md).toContain('no AI summary');
                for (const body of [html, md]) {
                    expect(body).not.toContain('api.weather.gov/products/other');
                    expect(body).toContain('Patchy fog is expected this morning.');
                }
            }
            expect(fetches.calls).toEqual([]);
        } finally {
            fetches.restore();
            __setSharedCacheBackendForTests(null);
            for (const [key, value] of Object.entries(env)) {
                if (value === undefined) delete process.env[key];
                else process.env[key] = value;
            }
        }
    });

    it('keeps short weather sentences and their timing, dropping signatures and stamps', () => {
        const text = 'Issued 545 AM CDT Mon Sep 28 2026\n\nTuesday through Thursday:\n\nRain likely.\n\nCMiller';
        expect(sectionParagraphs(text)).toEqual(['Tuesday through Thursday: Rain likely.']);
    });

    it('omits absent and malformed dates instead of dating a discussion to the Unix epoch', () => {
        const page = '"@id": "https://plaincast.live/",';
        for (const value of [null, undefined, 0, '0', '2026-02-30T00:00:00Z', '2026-01-01T11:00:00']) {
            expect(isoInstant(value)).toBeNull();
            expect(formatIssued(value, 'America/Chicago')).toBeNull();
            expect(withDateModified(page, 'https://plaincast.live/', value)).toBe(page);
            expect(buildSsrHtml('MKX', 'Milwaukee', mkx.productText, value, '')).not.toContain(' · issued ');
        }
    });

    it('only links a single product at the NWS API origin', () => {
        expect(nwsProductUrl(source)).toBe(source);
        expect(nwsProductUrl('AFDMKX:1140')).toBe('https://api.weather.gov/products/AFDMKX%3A1140');
        for (const id of [null, '.', '..', '../x', 'a/b', 'x?y', 'https://example.org/id', '"><img>', 'x](url)']) {
            expect(nwsProductUrl(id)).toBeNull();
        }
    });
});
