import { HOME_TITLE, HOME_DESCRIPTION, HOME_MARKDOWN_HREF as url } from './seo.js';

// The production shell and a return to the homepage in React use the same data.
export function homeSchemas(count) {
    const website = {
        '@type': 'WebSite', name: 'Plaincast', url, inLanguage: 'en-US',
    };
    const author = { '@type': 'Person', name: 'Jonah Berg', url: 'https://jonahberg.com' };
    const context = { '@context': 'https://schema.org' };
    return [
        {
            ...context, '@type': 'WebPage', '@id': url, url,
            name: HOME_TITLE, description: HOME_DESCRIPTION, inLanguage: 'en-US',
            isPartOf: website, publisher: author,
            isBasedOn: { '@type': 'WebSite', name: 'National Weather Service', url: 'https://www.weather.gov/' },
            significantLink: url + 'o/',
        },
        { ...context, ...website, publisher: author },
        {
            ...context, '@type': 'WebApplication', name: 'Plaincast', url,
            description: 'An independent reader for National Weather Service Area Forecast Discussions, with plain-English summaries and the original text.',
            applicationCategory: 'WeatherApplication', operatingSystem: 'Any', author,
            isAccessibleForFree: true,
            offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
            featureList: [
                'Plain-English summaries with the original forecast discussion',
                'Definitions of weather terms',
                'Forecast history and changes between editions',
                count + ' NWS forecast offices',
            ],
            sameAs: ['https://github.com/jonahberg/plaincast'],
        },
    ];
}
