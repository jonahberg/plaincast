import { expect, test } from 'bun:test';
import { fetchAFDList, fetchProduct, historyItems, isNewerEdition } from '../shadcn/src/lib/nws.js';
import { resetBootForTests } from '../shadcn/src/lib/boot.js';

const issuance = hours => new Date(Date.now() - hours * 3600000).toISOString();
const product = (id, hours) => ({ id, issuanceTime: issuance(hours), productText: '.DISCUSSION...\nSnow likely after midnight.' });

test('a different product identifier alone cannot announce a new forecast', () => {
    const current = Date.now() - 3600000;
    expect(isNewerEdition(product('later', 0), 'now', current)).toBe(true);
    expect(isNewerEdition(product('earlier', 2), 'now', current)).toBe(false);
    expect(isNewerEdition({ id: 'other', issuanceTime: new Date(current).toISOString() }, 'now', current)).toBe(false);
    expect(isNewerEdition(product('now', 0), 'now', current)).toBe(false);
    expect(isNewerEdition({ id: 'missing' }, 'now', current)).toBe(false);
});

test('an office switch can recover the newer page edition when the browser list lags', async () => {
    const original = globalThis.fetch;
    const requests = [];
    let graph = [product('old', 18)];
    let boot = { v: 1, office: 'LOT', product: product('recent', 2) };
    try {
        resetBootForTests();
        globalThis.fetch = async url => {
            requests.push(url);
            if (url.startsWith('https://api.weather.gov/products/types/AFD/locations/')) return Response.json({ '@graph': graph });
            if (!boot) throw new Error('offline');
            return new Response('<script type="application/json" id="plaincast-boot">' + JSON.stringify(boot) + '</script>');
        };
        const items = historyItems(await fetchAFDList('LOT', { force: true }));
        expect(items.map(item => item.id)).toEqual(['recent', 'old']);
        expect((await fetchProduct(items[0].url)).id).toBe('recent');
        expect(requests).toHaveLength(2);
        expect(requests.at(-1)).toBe('/o/LOT/');
        expect((await fetchAFDList('LOX', { force: true }))[0].id).toBe('old');
        boot = { v: 1, office: 'LOX', product: product('older', 20) };
        expect((await fetchAFDList('LOX', { force: true }))[0].id).toBe('old');
        boot = null;
        expect((await fetchAFDList('LOX', { force: true }))[0].id).toBe('old');
        graph = [product('fresh', 1)];
        requests.length = 0;
        expect((await fetchAFDList('LOX', { force: true }))[0].id).toBe('fresh');
        expect(requests).toHaveLength(1);
    } finally {
        globalThis.fetch = original;
        resetBootForTests();
    }
});
