import { test, expect } from 'bun:test';
import { forecastJSON, officeEdition } from '../shadcn/src/lib/nws.js';
import { visibleReading, visitDay } from '../shadcn/src/lib/track.js';

test('retry temporary or incomplete results once, respect throttling and refuse other editions', async () => {
    const original = globalThis.fetch;
    try {
        for (const first of [new Response('', {status:503}), Response.json({})]) {
            let calls = 0;
            globalThis.fetch = async () => ++calls === 1 ? first : Response.json({ok:true});
            expect(await forecastJSON('/test', v => v.ok)).toEqual({ok:true});
            expect(calls).toBe(2);
        }
        for (const status of [404, 429, 503]) {
            let calls = 0;
            globalThis.fetch = async () => { calls++; return new Response('', {status}); };
            await expect(forecastJSON('/test', () => true)).rejects.toThrow(String(status));
            expect(calls).toBe(status === 503 ? 2 : 1);
        }
        const boot = {v:1, office:'LOX', product:{id:'new', issuanceTime:'2026-12-30T10:00Z', productText:'discussion'}};
        globalThis.fetch = async () => new Response('<script type="application/json" id="plaincast-boot">' + JSON.stringify(boot) + '</script>');
        expect(await officeEdition('LOT')).toBeNull();
        expect(await officeEdition('LOX','old')).toBeNull();
        expect((await officeEdition('LOX','new')).id).toBe('new');
        boot.product.issuanceTime = null;
        expect(await officeEdition('LOX')).toBeNull();
    } finally { globalThis.fetch = original; }
});

test('visible reading stops on cleanup and visit buckets never transmit timestamps', async () => {
    const doc = new EventTarget();
    let count = 0;
    doc.hidden = true;
    const cleanup = visibleReading(doc, () => count++, null, 5);
    await Bun.sleep(15);
    expect(count).toBe(0);
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    await Bun.sleep(15);
    cleanup();
    expect(count).toBe(1);
    visibleReading(doc, () => count++, null, 5)();
    await Bun.sleep(15);
    expect(count).toBe(1);
    const oldWindow = globalThis.window, storage = globalThis.localStorage;
    const data = [];
    let day;
    try {
        globalThis.window = {va: (_, e) => data.push(e.data)};
        globalThis.localStorage = {getItem: () => day, setItem: (_, v) => { day = v; }};
        for (const n of [20000,20000,20001,20006,20018]) visitDay(n * 86400000);
        expect(data).toEqual(['first','next_day','2_7','8_plus'].map(gap => ({gap})));
    } finally { globalThis.window = oldWindow; globalThis.localStorage = storage; }
});
