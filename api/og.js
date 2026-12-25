// Vercel serverless function: per-office OG share card, rendered as a real
// PNG (Twitter/iMessage/Slack/Discord/Facebook all refuse SVG og:images).
//
// GET /api/og?office=LOX          → latest edition's takeaway  (s-maxage=3600)
// GET /api/og?office=LOX&id=...   → that pinned edition's card (s-maxage=86400)
//
// Node runtime on purpose: matches every other endpoint's (req, res) handler
// style, keeps the shared _utils/_afd-sections imports, and lets vercel.json
// `includeFiles` ship the card font subsets. @vercel/og's Node build renders
// through satori + resvg-wasm, no native deps.
//
// Unfurls must never 404: any invalid input, missing edition, NWS failure, or
// render failure 302s to the static /og-image.png instead.

import { readFileSync } from 'node:fs';
import { ImageResponse } from '@vercel/og';
import { OFFICE_NAMES, OFFICE_TIMEZONES } from '../docs/js/offices.js';
import { fetchAFDList, fetchAFDProduct, productUrlFromItem } from './_utils.js';
import { extractLede, regexTranslate, sectionHealth } from './_afd-sections.js';
import { pickTranslations } from './_boot.js';
import { sharedGet, translationKey } from './_shared-cache.js';
import { parseSections } from '../shadcn/src/lib/afd.js';
import { fallbackBrief } from '../shadcn/src/lib/brief.js';
import { formatInZone } from '../shadcn/src/lib/format.js';

// ─── Card identity: the shadcn look (DESIGN.md, current) ────────────
// Same neutral tokens as shadcn/src/index.css (light theme), Geist type.
// The site itself uses the system font stack, which a PNG cannot carry, so
// the card uses Geist, shadcn's default typeface.
const BACKGROUND = '#ffffff';   // --background oklch(1 0 0)
const FOREGROUND = '#0a0a0a';   // --foreground oklch(0.145 0 0)
const MUTED = '#737373';        // --muted-foreground oklch(0.556 0 0)
const BORDER = '#e5e5e5';       // --border oklch(0.922 0 0)

const WIDTH = 1200;
const HEIGHT = 630;

// Same id contract as api/translate-issuance.js.
const ID_RE = /^[\w.:-]+$/;
const ID_MAX = 64;

const FALLBACK_TAKEAWAY = 'What the forecast actually says.';

// Card-only static TTF subsets of Geist (OFL, api/_og-fonts/GEIST-LICENSE.txt):
// Regular + SemiBold, latin + latin-1 + typographic punctuation, ~30KB each.
// GPOS/GSUB/kern are stripped on purpose: satori mis-applies Geist's kerning
// around spaces (visibly uneven word gaps). Regenerate with fonttools:
//   pyftsubset Geist-<W>.ttf --unicodes=U+0020-007E,U+00A0-00FF,U+2013,U+2014,
//     U+2018,U+2019,U+201C,U+201D,U+2022,U+2026,U+00B7,U+00B0
//     --layout-features='' --drop-tables+=GPOS,GSUB,kern
// import.meta.url-relative reads are traced by Vercel's bundler; vercel.json
// includeFiles is belt-and-braces.
let fontCache = null;
function loadFonts() {
    if (!fontCache) {
        fontCache = [
            readFileSync(new URL('./_og-fonts/geist-regular-card.ttf', import.meta.url)),
            readFileSync(new URL('./_og-fonts/geist-semibold-card.ttf', import.meta.url)),
        ];
    }
    return fontCache;
}

// Offices already warned about unparseable AFDs (format drift), once per instance.
const warnedOffices = new Set();

// ─── clampTakeaway ──────────────────────────────────────────────────
// extractLede caps at ~500 chars — too long for a 3-line deck. Expand NWS
// shorthand, collapse whitespace, and cap at ~240 chars on a sentence
// boundary; satori's lineClamp adds the ellipsis if a line still overflows.
export function clampTakeaway(lede, max = 240) {
    let t = regexTranslate(String(lede ?? ''));
    t = t.replace(/\s+/g, ' ').trim();
    if (t.length <= max) return t;
    const sentences = t.match(/[^.!?]+[.!?]+(?:\s+|$)/g);
    if (sentences) {
        let out = '';
        for (const s of sentences) {
            if ((out + s).trim().length > max) break;
            out += s;
        }
        out = out.trim();
        if (out) return out;
    }
    return t.slice(0, max - 1).trimEnd() + '…';
}

// ─── buildDateline ──────────────────────────────────────────────────
// "Area Forecast Discussion · Fri, Jul 3, 7:49 PM EDT" in the office's
// local time (same date/time split as api/feed.js — a single
// toLocaleString varies across ICU versions).
export function buildDateline(issuanceTime, office) {
    const base = 'Area Forecast Discussion';
    const issued = issuanceTime ? new Date(issuanceTime) : null;
    if (!issued || Number.isNaN(issued.getTime())) return base;
    const timeZone = OFFICE_TIMEZONES[office] || 'UTC';
    const date = issued.toLocaleDateString('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric' });
    // formatInZone: ChST and SST, as NWS writes them (shadcn/src/lib/format.js).
    const time = formatInZone(issued, { timeZone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
    return `${base} \u00b7 ${date}, ${time}`.replace(/[\u202f\u00a0]/g, ' ');
}

// ─── buildCardElement ───────────────────────────────────────────────
// Pure satori element tree (object form — no JSX in this repo), exported so
// tests can assert card content without rasterizing. Keep the office and
// timestamp in their own rows so the headline has the full width.
export function buildCardElement({ city, dateline, headline, takeaway }) {
    const div = (style, children) => ({ type: 'div', props: { style, children } });
    const row = { display: 'flex', alignItems: 'center', justifyContent: 'space-between' };
    const headlineSize = !headline ? 72 : headline.length > 70 ? 50 : headline.length > 50 ? 56 : 62;
    const body = [];
    if (headline) body.push(div({ fontSize: 26, fontWeight: 600, marginBottom: 14 }, city));
    body.push(div({
        display: 'block', fontSize: headlineSize, letterSpacing: '-1.8px', fontWeight: 600,
        lineClamp: 3, lineHeight: 1.09,
    }, headline || city));
    if (takeaway) body.push(div({
        display: 'block', marginTop: 20, lineHeight: 1.32, lineClamp: 3,
        fontSize: headline ? 30 : 34, color: '#404040',
    }, takeaway));
    return div({
        width: '100%', height: '100%', padding: '40px 64px',
        display: 'flex', flexDirection: 'column', fontFamily: 'Geist', fontWeight: 400,
        backgroundColor: BACKGROUND, color: FOREGROUND,
    }, [
        div({ ...row, paddingBottom: 16, borderBottom: '3px solid ' + FOREGROUND }, [
            div({ fontSize: 42, fontWeight: 600, letterSpacing: '-1.2px' }, 'Plaincast'),
            div({ fontSize: 22, color: MUTED }, dateline),
        ]),
        div({ display: 'flex', flexDirection: 'column', flexGrow: 1, justifyContent: 'center' }, body),
        div({ ...row, paddingTop: 18, borderTop: '2px solid ' + BORDER, fontSize: 22 }, [
            div({ color: '#0f766e', fontWeight: 600 }, 'plaincast.live'),
            div({ color: MUTED }, 'Based on the National Weather Service discussion'),
        ]),
    ]);
}

// ─── renderCardPng ──────────────────────────────────────────────────
export async function renderCardPng({ city, dateline, headline, takeaway }) {
    const [geistRegular, geistSemiBold] = loadFonts();
    const image = new ImageResponse(buildCardElement({ city, dateline, headline, takeaway }), {
        width: WIDTH,
        height: HEIGHT,
        fonts: [
            { name: 'Geist', data: geistRegular, weight: 400, style: 'normal' },
            { name: 'Geist', data: geistSemiBold, weight: 600, style: 'normal' },
        ],
    });
    return Buffer.from(await image.arrayBuffer());
}

function fallback(res, { permanent = false } = {}) {
    // Permanently-invalid inputs can cache the redirect for a day; transient
    // NWS/render failures keep it short so recovery is quick.
    res.setHeader('Cache-Control', permanent ? 'public, s-maxage=86400' : 'public, s-maxage=300');
    return res.redirect(302, '/og-image.png');
}

export default async function handler(req, res) {
    const office = String(req.query.office || '').toUpperCase();
    const city = OFFICE_NAMES[office];
    if (!city) return fallback(res, { permanent: true });

    const id = typeof req.query.id === 'string' ? req.query.id.trim() : '';
    if (id && (id.length > ID_MAX || !ID_RE.test(id))) return fallback(res, { permanent: true });

    try {
        const items = (await fetchAFDList(office, { signal: AbortSignal.timeout(5000) })).slice(0, 40);
        let item;
        if (id) {
            // Pinned edition: must name a genuinely retained issuance.
            item = items.find(it => (it?.id || it?.['@id']) === id);
            if (!item) return fallback(res);
        } else {
            item = items[0];
        }
        const prodUrl = productUrlFromItem(item);
        if (!prodUrl) return fallback(res);

        const prod = await fetchAFDProduct(prodUrl, { signal: AbortSignal.timeout(5000) });
        const text = typeof prod?.productText === 'string' ? prod.productText : '';

        const health = sectionHealth(text);
        if (health.sectionCount === 0 && !warnedOffices.has(office)) {
            warnedOffices.add(office);
            console.warn(`[og] AFD format drift: ${office} parsed 0 sections (format=${health.format})`);
        }

        // A crawler may read a validated brief, never trigger a translation.
        // Cold cache uses the same sentence selection as the reader's page.
        const productId = id || item.id || item['@id']?.split('/').pop();
        const entry = await sharedGet(translationKey(office, productId));
        const brief = pickTranslations(entry, office, productId, text).brief
            || fallbackBrief(parseSections(text).sections, OFFICE_TIMEZONES[office]);
        const headline = brief?.headline;
        const takeaway = brief ? brief.summary : clampTakeaway(extractLede(text)) || FALLBACK_TAKEAWAY;
        const dateline = buildDateline(prod?.issuanceTime, office);

        const png = await renderCardPng({ city, dateline, headline, takeaway });
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', id
            ? 'public, s-maxage=86400, stale-while-revalidate=2592000'
            : 'public, s-maxage=3600, stale-while-revalidate=7200');
        return res.status(200).send(png);
    } catch (e) {
        return fallback(res);
    }
}
