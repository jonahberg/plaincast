// Both representations cite the product actually rendered. A requested
// ?edition= may differ from it, so never derive the source from the URL.
import { formatInZone } from '../shadcn/src/lib/format.js';

const PRODUCT_BASE = 'https://api.weather.gov/products/';

export function nwsProductId(id) {
    if (typeof id !== 'string') return null;
    // An NWS listing can identify the product by its @id URL.
    const key = id.startsWith(PRODUCT_BASE) ? id.slice(PRODUCT_BASE.length) : id;
    if (!/^[\w.:-]{1,64}$/.test(key) || !/\w/.test(key)) return null;
    return key;
}

export function nwsProductUrl(id) {
    const key = nwsProductId(id);
    return key ? PRODUCT_BASE + encodeURIComponent(key) : null;
}

// Require a calendar date, a time and an explicit zone. Date.parse alone
// accepts ambiguous strings and normalises some impossible calendar dates.
const ISO_INSTANT = /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/;
export function isoInstant(value) {
    if (typeof value !== 'string' || !ISO_INSTANT.test(value) || !Number.isFinite(Date.parse(value))) return null;
    const day = value.slice(0, 10);
    return new Date(day).toISOString().startsWith(day) ? value : null;
}

export function formatIssued(iso, tz) {
    if (!isoInstant(iso)) return null;
    try {
        // Use NWS time zone names even where Intl prints a UTC offset.
        return formatInZone(new Date(iso), {
            weekday: 'long', month: 'long', day: 'numeric',
            hour: 'numeric', minute: '2-digit',
            timeZone: tz, timeZoneName: 'short',
        });
    } catch { return null; }
}
