// The sun's position here is a fraction of daylight, not an azimuth or
// forecast for clear skies. Anchor the calculation near *local* noon so
// an office near midnight gets the right civil date, even across the IDL.
import { sunTimes } from './almanac.js';
import { localHour } from './format.js';

export function daylightAt(coords, zone, now) {
    if (!coords || !zone || !Number.isFinite(now.getTime())) return null;
    const midday = new Date(now.getTime() + (12 - localHour(now, zone)) * 3600000);
    const times = sunTimes(coords[0], coords[1], midday);
    if (!times) return null;
    const span = times.sunset - times.sunrise;
    if (!(span > 0)) return null;
    const fraction = (now - times.sunrise) / span;
    return {
        ...times, minutes: Math.round(span / 60000),
        progress: fraction >= 0 && fraction <= 1 ? fraction : null,
    };
}
