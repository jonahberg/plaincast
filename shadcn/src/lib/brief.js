// This path runs immediately, including on a cold page, offline, and in OG.
// Rank complete NWS sentences. Never generate numbers, places, probabilities
// or causality. Keep a separate slot for a later consequential development
// even if the synopsis opens with routine weather or a different hazard.
import { splitTakeawayItems, translateToPlainEnglish } from './afd.js';

export function readBrief(value) {
    if (!value || typeof value !== 'object') return null;
    const { headline, summary, watch = '' } = value;
    if (![headline, summary, watch].every(s => typeof s === 'string' && !/[<>]/.test(s))) return null;
    if (!headline.trim() || !summary.trim() || headline.length > 100 || summary.length > 320 || watch.length > 240) return null;
    return { headline: headline.trim(), summary: summary.trim(), watch: watch.trim() };
}

const PUBLIC = /^(Messages|Synopsis|Near Term|Short Term|Long Term|Update|Discussion|Fire Weather|Hydrology)$/;
const TOP = /^(Messages|Synopsis)$/;
const MAJOR = /\b(?:life[- ]threatening|destructive|damaging winds?|flash flood\w*|(?:major|significant|widespread|severe) flood\w*|tornado\w*|hurricane\w*|typhoon\w*|storm surge|blizzard\w*|dangerous heat|extreme heat|red flag warning|critical fire weather|ice storm|atmospheric river|evacuat\w*|whiteouts?)\b/i;
const IMPACT = /\b(?:warnings?|watches|watch|severe|stronger storm|heavy (?:rain\w*|snow\w*)|flood\w*|landslides?|debris flows?|mudslides?|freezing rain|excessive heat|dangerous|hazardous|high surf|winter storm|high winds?|wildfires?)\b/i;
const LOW = /\b(?:no|none|not|unlikely|without|little|low (?:chance|risk)|minimal|limited|diminish\w*|end(?:ed|ing)|expir\w*|cancel\w*|yesterday|previously)\b/i;
const CAVEAT = /\b(?:remains? tricky|uncertain\w*|remains? unclear|models? (?:disagree|diverge)|low confidence|confidence (?:remains|is) low|(?:could|may) (?:still |well )?change)\b/i;
const DEPENDENT = /^(?:along with|it|they|these|this|those|such|also|however|otherwise|therefore|additionally|the latter|that|he|she)\b/i;

function priority(s) {
    if (LOW.test(s) || /\b(?:remnants?|Hurricane Center|small fraction|very small chance|isolated member|[0-9]+ percent of members)\b/i.test(s)) return 0;
    return MAJOR.test(s) ? 3 : IMPACT.test(s) ? 2 : 0;
}

function sentences(section, tz) {
    const clean = section.text.replace(/^(?:Issued|Updated) at [^\n]+$/gim, '')
        .replace(/^\s*\d{1,2}\/\d{3,4}\s*(?:AM|PM|Z)\.?/i, '').trim();
    const parts = splitTakeawayItems(clean)?.items || clean.split(/\n\s*\n/);
    const lines = [];
    for (const part of parts) {
        const text = part.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').replace(/\s+/g, ' ').trim();
        if (!text || /https?:|^\*\*\*/i.test(text)) continue;
        // Protect abbreviations such as "St. Louis" and decimal values.
        const items = text.split(/(?<!\b(?:St|Mt|Pt|Ft|Dr|[A-Z]))(?<!\b[ap]\.m)[.!?](?=\s+[A-Z0-9])/);
        for (const item of items) {
            const raw = item.trim();
            if (raw.length < 12 || raw.length > 310 || DEPENDENT.test(raw)
                || /(?:\b(?:TAF|PWAT|QPF|CAPE|HREF|mb|dam|decameters?)\b|^\d+\/|\*\*|&&|[<>]{2})/i.test(raw)) continue;
            const plain = translateToPlainEnglish(raw, tz).replace(/<[^>]+>/g, '')
                .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
                .replace(/\bNew Years (Day|Eve)\b/gi, 'New Year’s $1')
                .replace(/\b(flooding|wind damage) issues\b/gi, '$1')
                .replace(/\bmid- (morning|afternoon|evening)\b/gi, 'mid-$1')
                .replace(/\s+/g, ' ').trim();
            if (!plain || plain.length > 310 || !/^[A-Za-z0-9]/.test(plain)) continue;
            lines.push(/[.!?]$/.test(plain) ? plain : plain + '.');
        }
    }
    return lines;
}

// Long sentences often need every clause to retain the "where" and
// "possibly". Give them a topic heading and keep the sentence underneath.
// No severity, time or location is inferred from an office name.
function topicHeading(lead) {
    if (LOW.test(lead)) return '';
    const topics = [
        [/\bflash flooding\b/i, 'Flash flooding'],
        [/\bfire weather\b/i, 'Fire weather'],
        [/\b(?:rain\w*|showers?)\b.*\bsnow\w*\b/i, 'Rain and snow'],
        [/\bflood\w*\b.*\bwind\w*\b/i, 'Flooding and wind'],
        [/\b(?:rain\w*|showers?)\b.*\bflood\w*\b|\bflood\w*\b.*\brain\w*\b/i, 'Rain and flooding'],
        [/\b(?:wind\w*|gusts?)\b.*\bsnow\w*\b|\bsnow\w*\b.*\bwind\w*\b/i, 'Snow and wind'],
        [/\bstorm\w*\b.*\bsnow\w*\b/i, 'Storms and snow'],
        [/\b(?:fog|foggy)\b/i, 'Fog'],
        [/\bcoastal low\b/i, 'Low pressure near the coast'],
        [/\b(?:dry|drier)\b.*\b(?:warm|above average)\b/i, 'Dry weather and warmth'],
        [/\b(?:dry|drier)\b.*\brain\b/i, 'Dry weather and rain chances'],
        [/\b(?:dry|drier)\b/i, 'Dry weather'],
        [/\bthunderstorms?\b/i, 'Thunderstorms'],
        [/\bflood\w*\b/i, 'Flooding'],
        [/\b(?:rain\w*|showers?)\b/i, 'Rain'],
        [/\bsnow\w*\b/i, 'Snow'],
        [/\bheat\b/i, 'Heat'],
        [/\b(?:wind\w*|gusts?)\b/i, 'Wind'],
    ];
    const topic = topics.find(([pattern]) => pattern.test(lead))?.[1];
    return topic ? 'The outlook for ' + topic.toLowerCase() : '';
}

export function fallbackBrief(sections, tz) {
    const context = sections.filter(s => PUBLIC.test(s.key) && s.text);
    const front = context.filter(s => TOP.test(s.key)).flatMap(s => sentences(s, tz));
    const body = context.filter(s => !TOP.test(s.key)).flatMap(s => sentences(s, tz));
    const pool = [...new Set([...front, ...body])];
    if (!pool.length) return null;
    // Prefer the meteorologist's overview over isolated details. A major
    // impact further into the discussion can still displace a routine lead.
    const main = front.length ? front : body.slice(0, 4);
    const ranked = pool.filter(s => main.includes(s) ||
        (priority(s) === 3 && /\b(?:expected|likely|warning|forecast|dangerous|prepare|imminent|ongoing|possible)\b/i.test(s)))
        .sort((a, b) => priority(b) - priority(a));
    const lead = ranked[0];
    const other = ranked.find(s => s !== lead && main.includes(s) && s.length <= 200 && (!CAVEAT.test(s) || priority(s)));
    // Never put a less important sentence in larger type simply because
    // it is shorter. Long leads keep their full wording under a topic.
    // A qualified impact after a complete forecast clause can stand on its
    // own, but only with its uncertainty intact in the very next sentence.
    const split = lead.match(/^(.{12,93}\b(?:is|are) expected [^,]+), possibly with ([^,]+)\.$/i);
    const title = lead.length <= 100 && !/\bas well\b/i.test(lead) ? lead : '';
    const headline = title ? title.replace(/\.$/, '') : split?.[1] || topicHeading(lead);
    let summary = title === lead ? other || '' : lead;
    if (!title && split) {
        const detail = split[2];
        summary = 'Possible impacts include ' + detail + '.';
        if (other && summary.length + other.length < 290) summary += ' ' + other;
        const now = front[0];
        if (now && now !== lead && now !== other && /\b(today|tonight|weekend)\b/i.test(now)
            && /\bstorm\b.*\blater next week\b/i.test(split[1]) && now.length + summary.length <= 250) {
            summary = now + (other ? ' ' + other : '') + ' Next week’s storm could bring ' + detail + '.';
        }
    }
    if (!title && !split && other && summary.length + other.length < 290) summary += ' ' + other;
    // For a long mixed-precipitation outlook, keep the time and the
    // uncertainty together. Don't turn 'may change' into 'will change'.
    const mix = lead.match(/\brain\b.*?\b(?:changing|change|turning|turn) to snow (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)( night| morning| afternoon| evening)?(?=[,.])/i);
    const mixedTitle = mix && !LOW.test(lead.slice(0, mix.index + mix[0].length)) && !/\b(?:not|never|unlikely|before|after|until|except|only)\b/i.test(mix[0])
        ? 'Rain could turn to snow ' + mix[1] + (mix[2] || '') : '';
    const watch = pool.find(s => s !== title && !summary.includes(s) && s.length <= 210
        && !/\b(?:necessitates|axis of|ensemble|guidance|deterministic|synoptic|smeared|forcing|aloft)\b/i.test(s)
        && CAVEAT.test(s) && /\b(?:rain\w*|snow\w*|flood\w*|storm\w*|winds?|heat|temperatures?|ice|fog|timing|track)\b/i.test(s)
        && !/\b(?:its|this|that|their|these|those)\b/i.test(s)) || '';
    // Keep a preliminary accumulation forecast inseparable from the
    // forecaster's nearby qualification, even across a paragraph break.
    if (!watch && priority(lead) && /\b(?:rain|storm|flood|snow)/i.test(lead)) {
        for (const s of context) {
            const raw = s.text.replace(/\s+/g, ' ');
            const pair = raw.match(/\b(The (?:current |preliminary )?(?:rainfall|snowfall) forecast [^.]{1,140}\.)[^.]{0,155}\.?\s*((?:This|The) preliminary forecast (?:may|could) [^.]{1,64}\.)/i);
            if (pair && pair[1].length + pair[2].length <= 215 && !summary.includes(pair[1])) {
                return { headline, summary, watch: pair[1] + ' ' + pair[2] };
            }
        }
    }
    return { headline: (!title && mixedTitle) || headline, summary, watch };
}
