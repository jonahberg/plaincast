// Page-title formats shared by the React app and the SSR/baked pages
// (scripts/build-offices.mjs re-exports officeTitle from here), so the
// client-side document.title can never drift from the server's <title>.
// Pure and dependency-free: Vite bundles it and Bun tests import it directly.

export function officeTitle(city, code) {
    return `${city} NWS${code ? ` ${code}` : ''} Forecast Discussion · Plaincast`;
}

export function officeDescription(city, code) {
    return `Read the ${city} (${code}) Area Forecast Discussion in plain English. Compare updates and see what National Weather Service forecasters are watching.`;
}

export function officeImageAlt(city) {
    return `Latest NWS forecast for ${city}, decoded into plain English`;
}

export function changelogTitle(city) {
    return `Forecast Changelog · ${city} · Plaincast`;
}

export const SITE_ORIGIN = 'https://plaincast.live';

export function officeCanonical(code) {
    return `${SITE_ORIGIN}/o/${code}/`;
}

export function officeFeedHref(code) {
    return `/api/feed?office=${encodeURIComponent(code)}`;
}

// The homepage's own head values — the literal strings in shadcn/index.html
// (tests/shadcn-frontend.test.js pins them). Restored when the reader goes
// Back to `/` from an office page, which would otherwise keep that office's
// title and canonical.
export const HOME_TITLE = 'Plaincast | NWS Area Forecast Discussions in Plain English';
export const HOME_DESCRIPTION = 'Read what National Weather Service forecasters expect for your region, why the forecast changed and where they see uncertainty. Compare the original discussion.';
export const HOME_CANONICAL = SITE_ORIGIN;
export const HOME_MARKDOWN_HREF = `${SITE_ORIGIN}/`;

// Shared by the server and in-app navigation. The server inserts the
// issuance time after @id when it has a current forecast for this office.
export function officeSchema(code, city) {
    const url = officeCanonical(code);
    return {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        '@id': url,
        url,
        name: officeTitle(city, code),
        description: officeDescription(city, code),
        inLanguage: 'en-US',
        isPartOf: {
            '@type': 'WebSite',
            name: 'Plaincast',
            url: SITE_ORIGIN,
        },
        about: {
            '@type': 'Place',
            name: city,
            description: `Forecast area of the National Weather Service ${city} office (${code})`,
        },
        breadcrumb: {
            '@type': 'BreadcrumbList',
            itemListElement: [
                { '@type': 'ListItem', position: 1, name: 'Plaincast', item: `${SITE_ORIGIN}/` },
                { '@type': 'ListItem', position: 2, name: `${city} (${code})`, item: url },
            ],
        },
        significantLink: `${url}?view=changelog`,
    };
}

// Head values for the current client-side route: `office` null means the
// homepage URL. Titles also feed og:title / twitter:title (the baked office
// pages carry the office title there).
export function headFor({ office = null, city = '', changelog = false } = {}) {
    if (!office) {
        return { title: HOME_TITLE, canonical: HOME_CANONICAL, markdown: HOME_MARKDOWN_HREF };
    }
    const canonical = officeCanonical(office);
    return {
        title: changelog ? changelogTitle(city) : officeTitle(city, office),
        canonical,
        markdown: canonical,
    };
}
