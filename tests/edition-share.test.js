import { expect, test } from 'bun:test';
import { clippingData, renderClipping, wrapText } from '../shadcn/src/lib/clipping.js';

const options = {
    office: 'LOX', city: 'Los Angeles', timeZone: 'America/Los_Angeles',
    shareUrl: 'https://example.org/o/LOX/?utm_test=1&edition=one#section',
    issuedAt: '2026-12-25T18:06:00Z',
    brief: { headline: 'Rain possible next week', summary: 'Dry this weekend.', watch: 'Timing is uncertain.' },
};

test('edition clippings pin the actual release, use local time and strip unrelated parameters', () => {
    const data = clippingData(options);
    expect(data.url).toBe('https://plaincast.live/o/LOX/?edition=one');
    expect(data.stamp).toContain('10:06 AM PST');
    expect(data.filename).toEndWith('.png');
    expect(data.watch).toBe(options.brief.watch);
    for (const url of ['https://example.org/o/LOX/', 'https://example.org/o/LOX/?view=changelog']) {
        expect(clippingData({ ...options, shareUrl: url }).filename).toBeUndefined();
    }
});

test('a long watch keeps its final qualifier and the canvas grows to include the edition URL', async () => {
    const watch = 'Amounts remain uncertain. '.repeat(8).trim();
    const data = { ...clippingData(options), watch };
    expect(wrapText(watch, text => text.length < 38).join(' ')).toBe(watch);
    const rows = [];
    const ctx = { fillRect() {}, measureText: s => ({ width: s.length * 25 }), fillText: (text, x, y) => rows.push({ text, y }) };
    const canvas = { getContext: () => ctx, toBlob: (cb, type) => cb({ type }) };
    const original = globalThis.document;
    try {
        globalThis.document = {};
        expect((await renderClipping(canvas, data)).type).toBe('image/png');
    } finally {
        if (original === undefined) delete globalThis.document;
        else globalThis.document = original;
    }
    expect(rows.map(r => r.text).join(' ')).toContain(watch);
    expect(rows.at(-1).text).toContain('?edition=one');
    expect(rows.at(-1).y).toBeLessThan(canvas.height);
});
