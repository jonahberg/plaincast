import { OFFICE_NAMES } from '../../../docs/js/offices.js';
import { homeSchemas } from './home-schemas.js';
import {
    HOME_CANONICAL, HOME_DESCRIPTION, SITE_ORIGIN,
    officeDescription, officeFeedHref, officeImageAlt, officeSchema,
} from './seo.js';

const OFFICE_COUNT = Object.keys(OFFICE_NAMES).length;
const HOME_IMAGE_ALT = 'The NWS forecast, decoded into plain English';

// Mirrors api/office-page.js pinEditionMeta. A shared edition has its own
// card, but the office is still the canonical page for search and Markdown.
function shareMeta(head, office, edition) {
    if (head.canonical === HOME_CANONICAL) {
        return {
            url: HOME_CANONICAL, description: HOME_DESCRIPTION,
            image: `${SITE_ORIGIN}/og-image.png`, alt: HOME_IMAGE_ALT,
        };
    }
    const city = OFFICE_NAMES[office];
    const pinned = edition && /^[\w.:-]{1,64}$/.test(edition);
    return {
        url: head.canonical + (pinned ? `?edition=${edition}` : ''),
        description: officeDescription(city, office),
        image: `${SITE_ORIGIN}/api/og?office=${office}` + (pinned ? `&id=${edition}` : ''),
        alt: officeImageAlt(city),
    };
}

// Keep server details, including dateModified, while the app loads. Only
// rebuild the blocks when navigating to a different canonical resource.
function syncSchemas(doc, head, office, issuedIso) {
    const pageId = new URL(head.canonical).href;
    const scripts = doc.head.querySelectorAll('script[type="application/ld+json"]');
    for (const script of scripts) {
        let data;
        try { data = JSON.parse(script.textContent); } catch { continue; }
        if (data?.['@type'] !== 'WebPage' || data['@id'] !== pageId) continue;
        const previous = Date.parse(data.dateModified);
        if (issuedIso && (!Number.isFinite(previous) || Date.parse(issuedIso) > previous)) {
            data.dateModified = issuedIso;
            script.textContent = JSON.stringify(data);
        }
        return;
    }

    const schemas = head.canonical === HOME_CANONICAL
        ? homeSchemas(OFFICE_COUNT)
        : [officeSchema(office, OFFICE_NAMES[office])];
    for (const script of scripts) script.remove();
    for (const data of schemas) {
        const script = doc.createElement('script');
        script.type = 'application/ld+json';
        if (issuedIso && data['@type'] === 'WebPage') data.dateModified = issuedIso;
        script.textContent = JSON.stringify(data);
        doc.head.append(script);
    }
}

export function syncPageHead(doc, head, { office, edition = null, issuedIso = null }) {
    const share = shareMeta(head, office, edition);
    const set = (selector, value, attr = 'content') => {
        doc.head.querySelector(selector)?.setAttribute(attr, value);
    };
    doc.title = head.title;
    set('meta[name="description"]', share.description);
    set('meta[property="og:url"]', share.url);
    for (const [key, value] of Object.entries({
        title: head.title, description: share.description, image: share.image, 'image:alt': share.alt,
    })) {
        set(`meta[property="og:${key}"]`, value);
        set(`meta[name="twitter:${key}"]`, value);
    }
    set('link[rel="canonical"]', head.canonical, 'href');
    set('link[rel="alternate"][type="text/markdown"]', head.markdown, 'href');
    set('link[rel="alternate"][type="application/rss+xml"]', officeFeedHref(office), 'href');
    syncSchemas(doc, head, office, issuedIso);
}
