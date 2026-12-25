import { expect, test } from 'bun:test';
import { OFFICE_NAMES, OFFICE_STATES, ISSUING_OFFICE_TO_CODE } from '../docs/js/offices.js';
import { officeChoices } from '../shadcn/src/lib/office-search.js';

const results = query => officeChoices(query, 'LOX').flatMap(g => g.codes);

test('the current office is first and appears just once, even for a one-office region', () => {
    for (const current of ['LOX', 'SJU']) {
        const groups = officeChoices('  ', current);
        expect(groups[0].codes).toEqual([current]);
        expect(groups.every(g => g.codes.length > 0)).toBe(true);
        expect(groups.flatMap(g => g.codes).sort()).toEqual(Object.keys(OFFICE_NAMES).sort());
    }
});

test('every display name, office code and four-letter issuing ID resolves to the right office first', () => {
    for (const [code, name] of Object.entries(OFFICE_NAMES)) {
        expect(results(code.toLowerCase())[0]).toBe(code);
        expect(results(name)[0]).toBe(code);
    }
    for (const [id, code] of Object.entries(ISSUING_OFFICE_TO_CODE)) expect(results(id)[0]).toBe(code);
});

test('users can search with place names, abbreviations, station IDs, and NWS sender names', () => {
    for (const [query, code] of [
        [' L.A. ', 'LOX'], ['Los Angeles, CA', 'LOX'], ['lax', 'LOX'], ['KORD', 'LOT'],
        ['N.Y.C.', 'OKX'], ['S.F.', 'MTR'], ['St Louis', 'LSX'], ['portland or', 'PQR'], ['portland maine', 'GYX'],
        ['baltimore', 'LWX'], ['Mount Holly', 'PHI'], ['Ft. Worth', 'FWD'],
    ]) expect(results(query)[0]).toBe(code);
    expect(results('midwest')).toContain('LOT');
    expect(results('California').sort()).toEqual(Object.keys(OFFICE_NAMES).filter(c => OFFICE_STATES[c] === 'CA').sort());
    expect(results('??')).toEqual([]);
    expect(results('nonexistent')).toEqual([]);
});
