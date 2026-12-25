import { describe, it, expect } from 'bun:test';
import { syncPageHead } from '../shadcn/src/lib/document-head.js';
import { headFor, HOME_TITLE, HOME_DESCRIPTION, officeDescription, officeSchema } from '../shadcn/src/lib/seo.js';

// A small document double keeps route transitions testable in Bun without
// loading the forecast, browser, or a second DOM implementation.
function documentHead() {
    const attrs = new Map();
    const scripts = new Set();
    return {
        head: {
            querySelector: key => ({ setAttribute: (_, value) => attrs.set(key, value) }),
            querySelectorAll: () => [...scripts],
            append: script => scripts.add(script),
        },
        createElement: () => ({ remove() { scripts.delete(this); } }),
        read: key => attrs.get(key),
        schemas: () => [...scripts].map(script => JSON.parse(script.textContent)),
    };
}

const chicago = headFor({ office: 'LOT', city: 'Chicago' });
const issuedIso = '2026-07-03T11:40:00.000Z';

describe('in-app changes to search and share metadata', () => {
    it('preserves the server issuance and extra fields, then updates only for fresher data', () => {
        const doc = documentHead();
        const server = { ...officeSchema('LOT', 'Chicago'), dateModified: '2026-07-03T11:40:00+00:00', inLanguage: 'en' };
        doc.head.append({ textContent: JSON.stringify(server) });
        for (const time of [null, issuedIso, '2026-07-02T00:00:00Z']) {
            syncPageHead(doc, chicago, { office: 'LOT', issuedIso: time });
            expect(doc.schemas()).toEqual([server]);
        }
        const newer = '2026-07-04T00:00:00Z';
        syncPageHead(doc, chicago, { office: 'LOT', issuedIso: newer });
        expect(doc.schemas()).toEqual([{ ...server, dateModified: newer }]);
    });

    it('switches offices without leaking a pinned image, date or description and restores the homepage', () => {
        const doc = documentHead();
        syncPageHead(doc, chicago, { office: 'LOT', edition: 'ed-1', issuedIso });
        expect(doc.title).toBe('Chicago NWS LOT Forecast Discussion · Plaincast');
        expect(doc.schemas()[0].name).toBe(doc.title);
        expect(doc.read('meta[property="og:url"]')).toBe('https://plaincast.live/o/LOT/?edition=ed-1');
        expect(doc.read('link[rel="canonical"]')).toBe('https://plaincast.live/o/LOT/');
        expect(doc.read('meta[name="twitter:image"]')).toBe('https://plaincast.live/api/og?office=LOT&id=ed-1');
        expect(doc.schemas()[0].dateModified).toBe(issuedIso);

        const la = headFor({ office: 'LOX', city: 'Los Angeles', changelog: true });
        syncPageHead(doc, la, { office: 'LOX' });
        expect(doc.title).toBe(la.title);
        expect(doc.schemas()).toEqual([officeSchema('LOX', 'Los Angeles')]);
        expect(doc.read('meta[property="og:description"]')).toBe(officeDescription('Los Angeles', 'LOX'));
        expect(doc.read('meta[property="og:image"]')).toBe('https://plaincast.live/api/og?office=LOX');
        expect(doc.read('link[rel="alternate"][type="text/markdown"]')).toBe(la.canonical);

        syncPageHead(doc, headFor(), { office: 'LOT' });
        expect(doc.title).toBe(HOME_TITLE);
        expect(doc.read('meta[name="description"]')).toBe(HOME_DESCRIPTION);
        expect(doc.read('meta[name="twitter:description"]')).toBe(HOME_DESCRIPTION);
        expect(doc.read('meta[property="og:image"]')).toBe('https://plaincast.live/og-image.png');
        expect(doc.read('link[rel="alternate"][type="application/rss+xml"]')).toBe('/api/feed?office=LOT');
        expect(doc.schemas().map(s => s['@type']).sort()).toEqual(['WebApplication', 'WebPage', 'WebSite']);
    });

    it('ignores invalid edition IDs when setting share links', () => {
        const doc = documentHead();
        syncPageHead(doc, chicago, { office: 'LOT', edition: 'bad&office=LOX' });
        expect(doc.read('meta[property="og:url"]')).toBe(chicago.canonical);
        expect(doc.read('meta[property="og:image"]')).toBe('https://plaincast.live/api/og?office=LOT');
    });
});
