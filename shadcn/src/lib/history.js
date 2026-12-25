import { stripHeaderStamp } from '../../../docs/js/untranslatable.js';

// These are reading filters over revised NWS passages, not declarations of a
// hazard. "No snow" and "snow remains possible" both belong in the snow story.
// Two mentions need not refer to the same storm or even the same county.
const topics = [
    ['Rain & flooding', /\b(?:rain\w*|showers?|flood\w*|atmospheric rivers?|downpours?|mudslides?|debris flows?)\b/i],
    ['Snow & ice', /\b(?:snow\w*|blizzards?|ice|icy|sleet|freezing rain|winter storms?)\b/i],
    ['Thunderstorms', /\b(?:thunder\w*|t-?storms?|lightning|hail|tornado\w*|severe storms?)\b/i],
    ['Tropical systems', /\b(?:hurricanes?|tropical (?:depressions?|cyclones?|storms?)|typhoons?|storm surge)\b/i],
    ['Wind', /\b(?:winds?|windy|gust\w*|santa anas?|gales?)\b/i],
    ['Heat & cold', /\b(?:heat|hot|warmer|cooler|temperature\w*|temps?|freeze|frost|cold|wind chill)\b/i],
    ['Fire weather', /\b(?:red flag|fire weather|wildfires?|smoke)\b/i],
    ['Coast', /\b(?:surf|rip currents?|swells?|coastal flood\w*|high tides?)\b/i],
];

function passages(text) {
    // Keep complete sentences including qualifiers. Don't present isolated
    // fragments of bullets, decimals, names, or a multi-part NWS sentence.
    return stripHeaderStamp(text || '').split(/\n\s*\n/).flatMap(block =>
        block.replace(/\s+/g, ' ').trim().replace(/^\d+[).]\s+/, '')
            .split(/(?<=[.!?])(?<!\bMt\.|\bSt\.|\bPt\.|\b[A-Z]\.)\s+(?=[A-Z])/)
    );
}

export function storyExcerpts(changed) {
    const excerpts = new Map();
    for (const { key, oldText, newText } of changed) {
        if (!/^(?:Messages|Synopsis|What has changed|Update|Discussion|Near Term|Short Term|Long Term|Hydrology|Fire Weather|Beaches)$/i.test(key)) continue;
        const previous = new Set(passages(oldText));
        for (const text of passages(newText)) {
            if (text.length < 16 || text.length > 400 || previous.has(text)) continue;
            if (/https?:|^\d+\/|\*\*|&&|\b(?:TAF|QPF|CAPE|PWAT|HREF|mb|dam|decameters?)\b/i.test(text)) continue;
            if (/^(?:It|These|Those|They|This|That|However|Instead|As a result)\b/i.test(text)) continue;
            for (const [topic, pattern] of topics) {
                if (!excerpts.has(topic) && pattern.test(text)) excerpts.set(topic, { key, text });
            }
        }
    }
    return excerpts;
}

export function recurringTopics(entries) {
    return topics.map(([topic]) => topic)
        .filter(topic => new Set(entries.map(entry => entry.excerpts.get(topic)?.text).filter(Boolean)).size > 1);
}

// Never turn an API outage, an expired predecessor, or a comparison to a
// different edition into a "nothing changed" message.
export function revisionSummary(data, entry) {
    if (!data || data.transient ||
        Date.parse(data.updated) !== entry.time.getTime() ||
        Date.parse(data.since) !== entry.prevTime.getTime()) return null;
    if (data.changelog === null) return { status: 'quiet', text: 'No significant change to the public forecast.' };
    if (typeof data.changelog !== 'string' || !data.changelog.trim()) return null;
    return { status: 'done', text: data.changelog };
}
