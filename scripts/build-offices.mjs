// Generates per-office SEO landing pages (docs/o/<CODE>/index.html),
// sitemap.xml, and api/_home-shell.html from the PRODUCTION APP SHELL —
// shadcn/index.html transformed to reference the built assets
// (scripts/app-shell.mjs). All committed to the repo and kept in sync by
// tests/seo-pages.test.js. Regenerate after editing shadcn/index.html:
//   bun scripts/build-offices.mjs
//
// docs/index.html is the LEGACY vanilla client's page — still committed and
// runnable locally, but since the shadcn edition became the production
// frontend it is no longer this generator's template.
//
// WHY api/_home-shell.html EXISTS: `/` must reach api/home.js, and vercel.json
// rewrites are evaluated AFTER `handle: filesystem` — so docs/index.html has to
// stay out of the deployed static root (.vercelignore) or it shadows the
// rewrite. But `.vercelignore` also removes a file from `includeFiles`
// (verified on a preview deploy 2026-08-21: both handlers lost their template
// and 307-looped), so the functions cannot reach the ignored file either. The
// fix is the convention api/_national-shell.html already uses: keep the shell
// under api/, underscore-prefixed so Vercel does not treat it as an endpoint,
// and ship it through includeFiles. docs/index.html remains the file humans
// edit and the local-dev homepage; this is its committed twin.
//
// The same office roster also drives four hand-written files, whose office
// LISTS (only) this script regenerates:
//   api/_national-shell.html  the National Desk's office index
//   docs/llms.txt             the "## Supported NWS Offices" section
//   docs/openapi.json         every `office` enum
//   vercel.json               the codes the legacy /?office= redirect matches
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { OFFICE_NAMES } from '../docs/js/offices.js';
import { OFFICE_GROUPS } from '../shadcn/src/lib/offices-groups.js';
import { buildAppShell, injectOfficeIndex, officeIndexCodes } from './app-shell.mjs';
import { officeTitle } from '../shadcn/src/lib/seo.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DOCS = join(__dirname, '..', 'docs');
const API = join(__dirname, '..', 'api');

// The bundled homepage shell — byte-identical to docs/index.html.
export const HOME_SHELL = join(API, '_home-shell.html');
export const NATIONAL_SHELL = join(API, '_national-shell.html');
export const LLMS_TXT = join(DOCS, 'llms.txt');
export const OPENAPI = join(DOCS, 'openapi.json');
export const VERCEL_JSON = join(__dirname, '..', 'vercel.json');

// Exact strings from docs/index.html that vary per office.
const TITLE_TEMPLATE = 'Plaincast - What the forecast actually says';
const DESC_TEMPLATE = 'NWS meteorologists write the real forecasts 3-4x daily, but in dense shorthand. Plaincast uses AI to translate them into plain English anyone can read.';
// Homepage og:image:alt / twitter:image:alt text; rewritten per office below.
const ALT_TEMPLATE = 'The NWS forecast, decoded into plain English';

export function escHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// officeTitle lives in shadcn/src/lib/seo.js so the React app's
// document.title uses the exact same format (re-exported for callers here).
export { officeTitle };
export function officeDescription(city, code) {
    return `The latest National Weather Service Area Forecast Discussion for ${city} (${code}), translated into plain English — the real forecast, decoded. Updated 3–4 times daily.`;
}
export function officeImageAlt(city) {
    return `Latest NWS forecast for ${city}, decoded into plain English`;
}

// Office-specific structured data: WebPage (with BreadcrumbList home→office)
// about a Place. It is the office page's ONLY block: the template's own
// blocks (the homepage's WebPage, and the site-wide WebApplication, FAQPage
// and HowTo) describe the homepage and stay there (renderOfficePage).
// api/office-page.js adds dateModified (the issuance time) after the @id line.
export function officeJsonLd(code, city) {
    const url = `https://plaincast.live/o/${code}/`;
    const data = {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        '@id': url,
        'url': url,
        'name': officeTitle(city),
        'description': officeDescription(city, code),
        'inLanguage': 'en-US',
        'isPartOf': {
            '@type': 'WebSite',
            'name': 'Plaincast',
            'url': 'https://plaincast.live'
        },
        'about': {
            '@type': 'Place',
            'name': city,
            'description': `Forecast area of the National Weather Service ${city} office (${code})`
        },
        'breadcrumb': {
            '@type': 'BreadcrumbList',
            'itemListElement': [
                { '@type': 'ListItem', 'position': 1, 'name': 'Plaincast', 'item': 'https://plaincast.live/' },
                { '@type': 'ListItem', 'position': 2, 'name': `${city} (${code})`, 'item': url }
            ]
        },
        'significantLink': `https://plaincast.live/o/${code}/?view=changelog`
    };
    // `<` escaped so the JSON can never terminate the <script> element early.
    const json = JSON.stringify(data, null, 4).replace(/</g, '\\u003c');
    return `<script type="application/ld+json">\n    ${json.split('\n').join('\n    ')}\n    </script>`;
}

// One JSON-LD <script> block, with its indentation and line break.
const JSON_LD_BLOCK_RE = /[ \t]*<script type="application\/ld\+json">[\s\S]*?<\/script>\n?/g;

// The template's structured data replaced by the office's own block, at the
// position of the first one (before </head> if the template has none).
export function withOfficeJsonLd(html, code, city) {
    let placed = false;
    const out = html.replace(JSON_LD_BLOCK_RE, () => {
        if (placed) return '';
        placed = true;
        return `    ${officeJsonLd(code, city)}\n`;
    });
    return placed ? out : out.replace('</head>', () => `${officeJsonLd(code, city)}\n</head>`);
}

export function renderOfficePage(template, code, city) {
    const title = escHtml(officeTitle(city));
    const desc = escHtml(officeDescription(city, code));
    // Structured data first: the homepage's WebPage block repeats the title
    // and description template strings, which the rewrites below would
    // otherwise turn into a second, contradictory office WebPage.
    let html = withOfficeJsonLd(template, code, city);
    // title appears in <title>, og:title, twitter:title; desc in 3 meta tags.
    html = html.split(TITLE_TEMPLATE).join(title);
    html = html.split(DESC_TEMPLATE).join(desc);
    // self-referential canonical + og:url
    html = html.replace('<link rel="canonical" href="https://plaincast.live">',
        `<link rel="canonical" href="https://plaincast.live/o/${code}/">`);
    // rel="alternate" must follow the canonical: it names the URL that serves
    // this page's Markdown twin, which is this office's page, not the homepage.
    html = html.replace('<link rel="alternate" type="text/markdown" href="https://plaincast.live/">',
        `<link rel="alternate" type="text/markdown" href="https://plaincast.live/o/${code}/">`);
    // The main-content <h1> names THIS office, not the site (see docs/index.html).
    html = html.replace('<h1 class="sr-only">Plaincast — the National Weather Service forecast, decoded into plain English</h1>',
        `<h1 class="sr-only">${escHtml(city)} (${code}) — the National Weather Service forecast in plain English · Plaincast</h1>`);
    html = html.replace('<meta property="og:url" content="https://plaincast.live">',
        `<meta property="og:url" content="https://plaincast.live/o/${code}/">`);
    // per-office OG share card: links unfurl with the office's own forecast
    // PNG (/api/og), not the generic homepage image. og:image:width/height
    // (1200×630) carry over from the template; og:image:type is added here
    // because the homepage keeps the static PNG without a type tag.
    html = html.replace('<meta property="og:image" content="https://plaincast.live/og-image.png">',
        `<meta property="og:image" content="https://plaincast.live/api/og?office=${code}">\n    <meta property="og:image:type" content="image/png">`);
    html = html.replace('<meta name="twitter:image" content="https://plaincast.live/og-image.png">',
        `<meta name="twitter:image" content="https://plaincast.live/api/og?office=${code}">`);
    // per-office image alt text (shared by og:image:alt + twitter:image:alt →
    // split/join rewrites both occurrences of the homepage template string)
    html = html.split(`content="${ALT_TEMPLATE}"`).join(`content="${escHtml(officeImageAlt(city))}"`);
    // per-office RSS auto-discovery
    // split/join, not replace: the head discovery link AND the colophon
    // subscribe link both carry office=LOX in the template (replace() only
    // rewrites the first occurrence).
    html = html.split('href="/api/feed?office=LOX"').join(`href="/api/feed?office=${code}"`);
    // relative assets must resolve from /o/<CODE>/ → make them absolute
    html = html.replace('href="manifest.json"', 'href="/manifest.json"');
    html = html.replace('href="styles.css"', 'href="/styles.css"');
    html = html.replace('src="js/app.js"', 'src="/js/app.js"');
    // mark this office's own entry in the footer office index
    html = html.replace(`<a href="/o/${code}/">`, `<a href="/o/${code}/" aria-current="page">`);
    return html;
}

// No <lastmod>, on purpose. Search engines read it as a claim about when the
// page's content last changed, and no date this generator can know is true:
// the homepage, /national/ and every office page change several times a day
// (each new NWS issuance), and the four prose pages render from one shared
// module (api/_pages.js) and shell, so a git date is not per page, and the
// commit that changes a page could not carry its own date here. A
// generation date was false for all of them. Deterministic: the output
// depends only on the office list, so regenerating changes nothing.
export function renderSitemap(codes) {
    const urls = ['  <url><loc>https://plaincast.live/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>'];
    urls.push('  <url><loc>https://plaincast.live/national/</loc><changefreq>daily</changefreq><priority>0.9</priority></url>');
    // Trust anchors: static prose, so they change on deploy rather than daily.
    for (const slug of ['about', 'contact', 'developers', 'privacy']) {
        urls.push(`  <url><loc>https://plaincast.live/${slug}</loc><changefreq>monthly</changefreq><priority>0.4</priority></url>`);
    }
    for (const code of codes) {
        urls.push(`  <url><loc>https://plaincast.live/o/${code}/</loc><changefreq>daily</changefreq><priority>0.8</priority></url>`);
    }
    return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join('\n')}
</urlset>
`;
}

// docs/llms.txt: the office section, from its heading up to the next "## ".
const LLMS_SECTION_RE = /## Supported NWS Offices[^\n]*\n[\s\S]*?(?=\n## )/;
export function renderLlmsOffices(llms) {
    const n = Object.keys(OFFICE_NAMES).length;
    const groups = OFFICE_GROUPS.map(g =>
        `**${g.label}:** ${g.codes.map(c => `${OFFICE_NAMES[c]} (${c})`).join(', ')}`);
    const section = [
        `## Supported NWS Offices (${n}, organized by region)`,
        '',
        `Each office has a dedicated page at https://plaincast.live/o/<CODE>/ — substitute the 3-letter code below (e.g. https://plaincast.live/o/LOX/ for Los Angeles). All ${n} are listed in https://plaincast.live/sitemap.xml.`,
        '',
        groups.join('\n\n'),
        '',
    ].join('\n');
    if (!LLMS_SECTION_RE.test(llms)) throw new Error('docs/llms.txt: "## Supported NWS Offices" section not found');
    return llms.replace(LLMS_SECTION_RE, () => section);
}

// docs/openapi.json: every enum whose items are 3-letter office codes, kept
// in the file's own formatting (indentation, \u escapes) — a JSON round-trip
// would rewrite the whole file.
const OFFICE_ENUM_RE = /("enum": \[\n)([ \t]*)"[A-Z]{3}",?\n(?:[ \t]*"[A-Z]{3}",?\n)*([ \t]*\])/g;
export function renderOpenApiEnums(spec, codes = Object.keys(OFFICE_NAMES)) {
    let count = 0;
    const out = spec.replace(OFFICE_ENUM_RE, (_, open, indent, close) => {
        count++;
        return `${open}${codes.map((c, i) => `${indent}"${c}"${i < codes.length - 1 ? ',' : ''}`).join('\n')}\n${close}`;
    });
    if (!count) throw new Error('docs/openapi.json: no office enum found');
    return out;
}

// vercel.json: the legacy /?office=<CODE> deep link answers 308 to
// /o/<CODE>/ (Vercel evaluates `redirects` before the filesystem and the
// rewrites; the request's query string, `office` included, passes through,
// and api/office-page.js then 308s /o/<CODE>/?office=… to the clean URL).
// The `has` value is an exact alternation of the roster, in any letter case
// ([Oo][Kk][Xx]: a regex flag is not portable here), so an unknown or
// malformed code does not match and falls through to api/home.js as before.
// A lowercase code lands on /o/okx/, which api/office-page.js serves with
// the canonical /o/OKX/. Anchored explicitly, so it means the same whether
// or not the platform anchors `has` values itself. Rewritten in place, as
// text: a JSON round-trip would reformat the whole file.
const anyCase = (code) => [...code].map(ch => `[${ch}${ch.toLowerCase()}]`).join('');
export function officeRedirectPattern(codes = Object.keys(OFFICE_NAMES)) {
    return `^(?<code>${codes.map(anyCase).join('|')})$`;
}
const OFFICE_REDIRECT_RE = /("key": "office", "value": ")\^\(\?<code>[A-Za-z|[\]]*\)\$(")/;
export function renderVercelRedirect(text, codes = Object.keys(OFFICE_NAMES)) {
    if (!OFFICE_REDIRECT_RE.test(text)) throw new Error('vercel.json: the /?office= redirect\'s `has` value was not found');
    return text.replace(OFFICE_REDIRECT_RE, (_, open, close) => `${open}${officeRedirectPattern(codes)}${close}`);
}

export function buildAll() {
    const template = buildAppShell();
    const codes = Object.keys(OFFICE_NAMES);
    // The picker order (region groups) must be exactly the roster.
    const indexCodes = officeIndexCodes();
    if (indexCodes.length !== codes.length || indexCodes.some((c, i) => c !== codes[i])) {
        throw new Error('OFFICE_GROUPS and OFFICE_NAMES disagree; run bun scripts/build-office-data.mjs');
    }
    for (const code of codes) {
        const dir = join(DOCS, 'o', code);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'index.html'), renderOfficePage(template, code, OFFICE_NAMES[code]));
    }
    writeFileSync(join(DOCS, 'sitemap.xml'), renderSitemap(codes));
    // The functions' copy of the homepage shell (see the header note).
    writeFileSync(HOME_SHELL, template);
    writeFileSync(NATIONAL_SHELL, injectOfficeIndex(readFileSync(NATIONAL_SHELL, 'utf8')));
    writeFileSync(LLMS_TXT, renderLlmsOffices(readFileSync(LLMS_TXT, 'utf8')));
    writeFileSync(OPENAPI, renderOpenApiEnums(readFileSync(OPENAPI, 'utf8')));
    writeFileSync(VERCEL_JSON, renderVercelRedirect(readFileSync(VERCEL_JSON, 'utf8'), codes));
    return codes.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const n = buildAll();
    console.log(`Generated ${n} office pages + sitemap.xml`);
}
