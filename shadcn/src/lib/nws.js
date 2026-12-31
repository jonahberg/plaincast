// ─── NWS API client ─────────────────────────────────────────────────
// Same public api.weather.gov endpoints the vanilla client uses, plus the
// deployed site's /api helpers (conditions, changelog) which soft-fail when
// unavailable (standalone dev).

import { parseBoot, readBoot } from './boot.js';
import { OFFICE_COORDS, OFFICE_STATES, OFFICE_SENDER, alertOfficeCode } from '../../../docs/js/offices.js';

const HEADERS = { 'User-Agent': 'Plaincast/1.0 (plaincast.live; shadcn edition)' };

// AFD product list, cached for 60s per office (shared by loads, the editions
// selector, and refresh polling — same shape as app.js fetchAFDListShared).
let afdListCache = { office: null, time: 0, graph: null };

// NWS edge caches can disagree. The page for an office can carry a more
// recent discussion than the list returned to the reader's browser. Reuse
// that product in the picker, history and reading view, without executing
// or importing any markup. Only recheck a list older than one typical
// issuance interval. This page request never runs a model.
const CHECK_AGE = 6 * 3600000;

export function isNewerEdition(item, id, issuedAt) {
    return Boolean(item?.id && item.id !== id && Number.isFinite(issuedAt)
        && Date.parse(item.issuanceTime) > issuedAt);
}

// One bounded same-origin fallback. Never substitute a different office or
// treat the latest discussion as an explicitly requested historical edition.
export async function officeEdition(office, edition = null) {
    if (!/^[A-Z]{3}$/.test(office)) return null;
    try {
        const page = await fetch(`/o/${office}/`, {
            headers: { Accept: 'text/html' }, signal: AbortSignal.timeout(2500),
        });
        if (page.ok) {
            const json = (await page.text()).match(/<script type="application\/json" id="plaincast-boot">([^<]+)<\/script>/)?.[1];
            const boot = parseBoot(json);
            if (boot?.office === office && (!edition || boot.product.id === edition)
                && Number.isFinite(Date.parse(boot.product.issuanceTime))) return boot.product;
        }
    } catch { /* The caller can still use its local copy. */ }
    return null;
}

// Retry only an interrupted or temporary read, once within the original
// ten-second budget. Do not replay 4xx responses (including throttling).
export async function forecastJSON(url, valid) {
    const deadline = Date.now() + 10000;
    for (let attempt = 0; ; attempt++) {
        try {
            const res = await fetch(url, {
                headers: HEADERS,
                signal: AbortSignal.timeout(Math.max(1, Math.min(6000, deadline - Date.now()))),
            });
            if (!res.ok) throw Object.assign(new Error(`NWS API error: ${res.status}`), { status: res.status });
            const data = await res.json();
            if (!valid(data)) throw new Error('Incomplete NWS response');
            return data;
        } catch (error) {
            if (attempt || error?.status < 500 || error?.name === 'AbortError'
                || globalThis.navigator?.onLine === false || Date.now() + 500 >= deadline) throw error;
            await new Promise(resolve => setTimeout(resolve, 250));
        }
    }
}

async function reconcileList(office, graph) {
    const latest = graph[0];
    const stamp = Date.parse(latest?.issuanceTime);
    if (!Number.isFinite(stamp)) return null;
    let candidate = latest;
    const consider = product => {
        if (isNewerEdition(product, candidate.id, Date.parse(candidate.issuanceTime))) candidate = product;
    };
    const embedded = readBoot();
    if (embedded?.office === office) consider(embedded.product);
    if (afdListCache.office === office) consider(afdListCache.supplement);
    if (Date.now() - Date.parse(candidate.issuanceTime) > CHECK_AGE && /^[A-Z]{3}$/.test(office)) {
        const product = await officeEdition(office);
        if (product) consider(product);
    }
    return candidate === latest ? null : candidate;
}

export async function fetchAFDList(office, { force = false } = {}) {
    if (!force && afdListCache.office === office && afdListCache.graph
        && Date.now() - afdListCache.time < 60 * 1000) {
        return afdListCache.graph;
    }
    const data = await forecastJSON(`https://api.weather.gov/products/types/AFD/locations/${office}`,
        value => Array.isArray(value?.['@graph']) && Boolean(value['@graph'][0]?.id));
    const list = Array.isArray(data?.['@graph']) ? data['@graph'] : [];
    const supplement = await reconcileList(office, list);
    const graph = supplement ? [supplement, ...list.filter(p => p.id !== supplement.id)] : list;
    afdListCache = { office, time: Date.now(), graph, supplement };
    return graph;
}

export function historyItems(graph, limit = 10) {
    return graph.slice(0, limit).map(item => ({
        id: item.id,
        url: item['@id'] || `https://api.weather.gov/products/${item.id}`,
        time: new Date(item.issuanceTime),
    }));
}

export async function fetchProduct(url) {
    const product = afdListCache.supplement;
    if (product && url === `https://api.weather.gov/products/${product.id}`) return product;
    return forecastJSON(url, value => typeof value?.productText === 'string' && value.productText.trim());
}

// True when an alert was issued by `office`. The WMO heading names the
// issuing office for every NWS alert (KOKX → OKX, PAFC → AFC — including
// Alaska alerts whose AWIPS id carries a zone code); the sender-name fragment
// is only the fallback for an alert without one.
export function alertIsFromOffice(props, office) {
    const issuer = alertOfficeCode(props);
    if (issuer) return issuer === office;
    const senderMatch = OFFICE_SENDER[office] || '';
    return !senderMatch || (props?.senderName || '').includes(senderMatch);
}

// Active alerts for the office's state, filtered to the ones this office
// issued. Returns { alerts, severe, ok } — `severe` is an active Severe/Extreme
// Warning (tightens the refresh poll, same as the vanilla client); `ok` is
// false when the feed could not be read, so the page never claims "No active
// alerts" on a failed fetch.
export async function fetchAlerts(office) {
    const state = OFFICE_STATES[office];
    if (!state) return { alerts: [], severe: false, ok: false };
    try {
        const res = await fetch(`https://api.weather.gov/alerts/active?area=${state}`, {
            headers: HEADERS,
            signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) return { alerts: [], severe: false, ok: false };
        const data = await res.json();
        if (!Array.isArray(data?.features)) return { alerts: [], severe: false, ok: false };
        let alerts = [];
        for (const f of data.features) {
            const p = f.properties;
            if (!alertIsFromOffice(p, office)) continue;
            alerts.push({
                id: p.id || f.id || '',
                event: p.event || '',
                headline: p.headline || p.event || '',
                description: p.description || '',
                instruction: p.instruction || '',
                severity: p.severity || '',
                onset: p.onset || '',
                ends: p.ends || '',        // event end — expires is only the message expiry
                expires: p.expires || '',
                areaDesc: p.areaDesc || '',
            });
        }
        const order = { warning: 0, watch: 1, advisory: 2, statement: 3 };
        alerts = dropExpiredAlerts(alerts);
        alerts.sort((a, b) => order[classifyAlertKind(a.event)] - order[classifyAlertKind(b.event)]);
        const severe = alerts.some(a =>
            /warning/i.test(a.event) && /severe|extreme/i.test(a.severity));
        return { alerts, severe, ok: true };
    } catch (e) {
        console.debug('Alert fetch failed', e);
        return { alerts: [], severe: false, ok: false };
    }
}

// True when the event name already contains the kind word ("Coastal Flood
// Advisory" / "Advisory"), so the kind badge would repeat it to a screen reader.
export function badgeRepeatsEvent(event, label) {
    return new RegExp(`\\b${label}\\b`, 'i').test(event || '');
}

// Alerts whose message has expired (or whose event has ended). Online, the
// /alerts/active feed never returns these; offline, the service worker serves
// the last cached response, where an expired Warning would still look live.
export function dropExpiredAlerts(alerts, now = Date.now()) {
    const past = (iso) => {
        if (!iso) return false;
        const t = Date.parse(iso);
        return Number.isFinite(t) && t <= now;
    };
    return alerts.filter(a => !past(a.expires) && !past(a.ends));
}

// One row per distinct (event, end time): a tropical system puts the same
// "Tropical Storm Watch until 1:00 PM" on every zone (HFO listed 38 rows, 19
// of them one watch). Groups keep first-seen order (fetchAlerts already sorts
// warnings first); the lead alert's fields stand for the group, `members`
// keeps every alert, `areas` is the de-duplicated zone list and
// `descriptions` the distinct texts (usually one).
export function alertGroupKey(alert) {
    return `${alert.event || ''}|${alert.ends || alert.expires || ''}`;
}

export function groupAlerts(alerts) {
    const groups = new Map();
    for (const a of alerts || []) {
        const key = alertGroupKey(a);
        let g = groups.get(key);
        if (!g) {
            g = { ...a, key, count: 0, members: [], areas: [], descriptions: [] };
            groups.set(key, g);
        }
        g.count++;
        g.members.push(a);
        for (const area of String(a.areaDesc || '').split(';').map(s => s.trim()).filter(Boolean)) {
            if (!g.areas.includes(area)) g.areas.push(area);
        }
        const text = (a.description || a.headline || '').trim();
        if (text && !g.descriptions.includes(text)) g.descriptions.push(text);
    }
    return [...groups.values()];
}

// Warning → warning, Watch → watch, Statement → statement, everything else →
// advisory (same default as the vanilla client's classifyAlertKind).
export function classifyAlertKind(eventName) {
    const e = eventName || '';
    if (/warning/i.test(e)) return 'warning';
    if (/watch/i.test(e)) return 'watch';
    if (/statement/i.test(e)) return 'statement';
    return 'advisory';
}

// An ISO instant as a short local clock: 'Thu 8:00 PM', or '8:00 PM' when it
// falls on the same local day as `nowMs`. '' for a falsy/unparseable instant.
export function formatAlertTime(iso, tz, nowMs = Date.now()) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const zone = tz || 'America/Los_Angeles';
    const dayOf = (ms) => new Intl.DateTimeFormat('en-US',
        { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric' }).format(new Date(ms));
    const time = new Intl.DateTimeFormat('en-US',
        { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(d);
    if (dayOf(d.getTime()) === dayOf(nowMs)) return time;
    const wd = new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short' }).format(d);
    return `${wd} ${time}`;
}

// The alert's time window: future onset → 'starts X → until Y'; already in
// effect → 'until Y'; nothing to show → null. (The vanilla formatUntilCell
// distinction the first shadcn pass lost.)
export function alertWindow(alert, tz, nowMs = Date.now()) {
    const end = formatAlertTime(alert.ends || alert.expires || '', tz, nowMs);
    if (!end) return null;
    const onsetMs = alert.onset ? new Date(alert.onset).getTime() : NaN;
    if (!isNaN(onsetMs) && onsetMs > nowMs) {
        return { upcoming: true, label: `${formatAlertTime(alert.onset, tz, nowMs)} → ${end}` };
    }
    return { upcoming: false, label: `until ${end}` };
}

// ─── Deployed-site helpers (soft-fail off-platform) ─────────────────

export async function fetchConditions(office) {
    try {
        const res = await fetch(`/api/conditions?office=${office}`);
        if (!res.ok) return null;
        return await res.json();
    } catch (e) {
        return null;
    }
}

// `id` pins the sentence to one issuance (the same ?id= the changelog ledger
// uses); without it, the endpoint describes the office's latest issuance.
// A missing comparison or failed model call is not a quiet forecast.
export function verifiedChange(data) {
    if (!data || data.transient) return null;
    if (typeof data.changelog === 'string' && data.changelog.trim()) return data;
    return data.changelog === null && Date.parse(data.since) < Date.parse(data.updated) ? data : null;
}

export async function fetchChangelog(office, id = null) {
    try {
        const pin = id ? `&id=${encodeURIComponent(id)}` : '';
        const res = await fetch(`/api/changelog?office=${office}${pin}`);
        if (!res.ok) return null;
        const data = await res.json();
        return verifiedChange(data);
    } catch (e) {
        return null;
    }
}

// ─── Geolocation → nearest office ───────────────────────────────────

function haversineDistance(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2
        + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function findNearestOffice(lat, lon) {
    let best = null;
    let bestDist = Infinity;
    for (const [code, [olat, olon]] of Object.entries(OFFICE_COORDS)) {
        const d = haversineDistance(lat, lon, olat, olon);
        if (d < bestDist) { bestDist = d; best = code; }
    }
    return best;
}
