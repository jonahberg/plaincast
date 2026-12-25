// Boot data for the React app, embedded by the server-rendered pages
// (api/home.js for `/`, api/office-page.js for `/o/CODE/`).
//
// The page already fetches the latest AFD product to build its digest. Handing
// that product to the app (plus the edition's AI translations and the "since
// the last update" sentence, when the AI endpoints have already stored them
// in the shared store, api/_shared-cache.js) lets the first React paint be
// the finished page: final text, final positions, no skeleton, no
// regex-then-AI swap while the reader scrolls. The page reads the store
// directly: no HTTP call to its own API, so a render (crawlers included) can
// never start a model run.
//
//   <script type="application/json" id="plaincast-boot">{…}</script>
//
// A `type="application/json"` block is data, not script: browsers never
// execute it, so the CSP (`script-src 'self'`, no 'unsafe-inline') is
// unaffected. It is placed outside <main>, just before the app's module
// script: it is the app's input, not page content, and the Markdown twin
// does not carry it. That says nothing about whether the page's own text
// includes AI: with PLAINCAST_AI_FOR_AGENTS=1, api/office-page.js and
// api/home.js put labelled AI summaries in <main> and in the Markdown.
//
// Shape (v1):
//   { v: 1, office, product: { id, issuanceTime, productText },
//     translations: { "<section key>": "<markdown>" } | null,
//     translationsComplete: boolean,
//     brief?: { headline: string, summary: string, watch: string },
//     changelog?: { changelog: string|null, since, updated } }
// `changelog` is present only when the server got a definitive answer for
// THIS issuance; absent means "unknown, fetch it yourself".
import { changelogKey, sharedGet, translationKey } from './_shared-cache.js';
import { untranslatableDisplayKeys } from './_translatable.js';
import { cleanBrief } from './_editorial.js';
import { PROD_SCRIPT_RE } from '../scripts/app-shell.mjs';

export const BOOT_ID = 'plaincast-boot';
export const BOOT_VERSION = 1;

// Cache policy: a page that carries a complete translation keeps the
// handler's normal CDN window. One without (cold translation, partial
// result, store miss or timeout) is regenerated soon, so the next reader
// gets the finished page once the translation exists.
export const SHORT_CACHE = 'public, s-maxage=120, stale-while-revalidate=3600';

export function cacheControlFor(boot, fullCache) {
    return boot && boot.translationsComplete ? fullCache : SHORT_CACHE;
}

// JSON for an HTML <script> data block. `<` / `>` / `&` are escaped so no
// sequence in the forecast text (`</script>`, `<!--`) can end the element or
// open a comment; U+2028/U+2029 are escaped for old JS-string consumers.
export function serializeBoot(data) {
    return JSON.stringify(data)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

export function bootScript(data) {
    return `<script type="application/json" id="${BOOT_ID}">${serializeBoot(data)}</script>`;
}

// Inserts the block before the app's module script, found by PATTERN: the
// committed shell names the placeholder /assets/app.js, the deployed one the
// build's /assets/app-<hash>.js (scripts/prepare-deploy.mjs rewrites it), and
// the tag is re-emitted exactly as found. A shell without that tag (template
// drift) simply carries no boot block: the app then loads the way it always
// has, so this never fails the page.
export function insertBoot(html, data) {
    if (!data || typeof html !== 'string' || !PROD_SCRIPT_RE.test(html)) return html;
    return html.replace(PROD_SCRIPT_RE, (tag) => `${bootScript(data)}\n    ${tag}`);
}

function sameInstant(a, b) {
    const ta = Date.parse(a);
    const tb = Date.parse(b);
    return Number.isFinite(ta) && Number.isFinite(tb) && ta === tb;
}

// The stored translate-issuance payload → { translations, complete }. Only
// string sections survive, only for the office + id that were asked for, and
// never one of the edition's never-translated sections (`productText` given:
// tables and short notes, docs/js/untranslatable.js), whose entry predates
// that rule.
export function pickTranslations(res, office, id, productText = null) {
    if (!res || typeof res !== 'object') return { translations: null, complete: false };
    if (res.office !== office) return { translations: null, complete: false };
    if (res.id !== id) return { translations: null, complete: false };
    const src = res.sections;
    if (!src || typeof src !== 'object' || Array.isArray(src)) return { translations: null, complete: false };
    const skip = typeof productText === 'string' ? untranslatableDisplayKeys(productText) : new Set();
    const translations = {};
    for (const [key, text] of Object.entries(src)) {
        if (skip.has(key)) continue;
        if (typeof text === 'string' && text.trim()) translations[key] = text;
    }
    if (Object.keys(translations).length === 0) return { translations: null, complete: false };
    const brief = cleanBrief(res.brief);
    return { translations, complete: res.complete === true, ...(brief ? { brief } : {}) };
}

// The stored /api/changelog verdict → the embedded value, or undefined when
// the server does not know the answer for THIS issuance (no entry yet, a
// transient failure, a verdict about another pair, a store timeout).
function pickChangelog(res, office, product) {
    if (!res || typeof res !== 'object' || res.transient) return undefined;
    if (res.office !== office || res.id !== product.id) return undefined;
    if (res.changelog !== null && typeof res.changelog !== 'string') return undefined;
    // `updated` is the issuance time of the edition the sentence describes.
    if (!res.updated || !sameInstant(res.updated, product.issuanceTime)) return undefined;
    return {
        changelog: res.changelog || null,
        since: typeof res.since === 'string' ? res.since : null,
        updated: res.updated,
    };
}

// Two reads of the shared store, in parallel: the complete translation of
// this office + edition (written by /api/translate-issuance), and the
// changelog verdict whose CURRENT issuance is this edition (written by
// /api/changelog). sharedGet never rejects: a miss, an error, its short
// timeout and "off Vercel" are all null, and the app then fetches both the
// way it always has. Start this as soon as the edition id is known and await
// it last.
export function fetchBootExtras(office, id) {
    return Promise.all([
        sharedGet(translationKey(office, id)),
        sharedGet(changelogKey(office, id)),
    ]).then(([translation, changelog]) => ({ translation, changelog }));
}

export function buildBoot({ office, product, extras }) {
    if (!product || typeof product.productText !== 'string' || !product.productText || !product.id) return null;
    const { translations, complete, brief } = pickTranslations(extras?.translation, office, product.id, product.productText);
    const boot = {
        v: BOOT_VERSION,
        office,
        product: {
            id: String(product.id),
            issuanceTime: typeof product.issuanceTime === 'string' ? product.issuanceTime : null,
            productText: product.productText,
        },
        translations,
        translationsComplete: Boolean(translations) && complete,
        ...(brief ? { brief } : {}),
    };
    const changelog = pickChangelog(extras?.changelog, office, product);
    if (changelog !== undefined) boot.changelog = changelog;
    return boot;
}
