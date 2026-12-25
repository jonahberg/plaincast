import { expect, test } from 'bun:test';
import { OFFICE_COORDS, OFFICE_TIMEZONES } from '../docs/js/offices.js';
import { daylightAt } from '../shadcn/src/lib/daylight.js';

test('near midnight, the almanac uses the civil date of the office, including across the date line', () => {
    for (const code of Object.keys(OFFICE_COORDS)) {
        const zone = OFFICE_TIMEZONES[code];
        const date = d => d.toLocaleDateString('en-US', { timeZone: zone });
        for (const dateISO of ['2026-03-08', '2026-06-21', '2026-11-01', '2026-12-21']) {
            for (const hour of [0, 7, 14, 23]) {
                const now = new Date(dateISO + 'T00:15Z');
                now.setUTCHours(hour);
                const day = daylightAt(OFFICE_COORDS[code], zone, now);
                if (day) {
                    // Use solar noon as the anchor. Alaska's midsummer
                    // sunset can fall the following day.
                    const noon = new Date((+day.sunrise + +day.sunset) / 2);
                    expect(date(noon)).toBe(date(now));
                }
            }
        }
    }
});

test('the indicator follows the time between sunrise and sunset and is absent at night', () => {
    const local = now => daylightAt(OFFICE_COORDS.LOX, OFFICE_TIMEZONES.LOX, now);
    const night = local(new Date('2026-12-25T10:00:00Z'));
    expect(night.progress).toBeNull();
    expect(local(night.sunrise).progress).toBe(0);
    expect(local(new Date((+night.sunrise + +night.sunset) / 2)).progress).toBeCloseTo(.5);
    expect(local(night.sunset).progress).toBe(1);
    expect(local(new Date(+night.sunset + 1)).progress).toBeNull();
    expect(daylightAt([89, 0], 'UTC', new Date('2026-12-25T12:00Z'))).toBeNull();
    expect(daylightAt(null, 'UTC', new Date())).toBeNull();
});
