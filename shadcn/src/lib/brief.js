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
const CAVEAT = /\b(?:uncertain\w*|remains? unclear|models? (?:disagree|diverge)|low confidence|confidence (?:remains|is) low|(?:could|may) (?:still |well )?change)\b/i;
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
                .replace(/\s+/g, ' ').trim();
            if (!plain || plain.length > 310 || !/^[A-Za-z0-9]/.test(plain)) continue;
            lines.push(/[.!?]$/.test(plain) ? plain : plain + '.');
        }
    }
    return lines;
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
    const other = ranked.find(s => s !== lead && main.includes(s) && s.length <= 200);
    // Never put a less important sentence in larger type simply because
    // it is shorter. Long leads use the place as the heading.
    const title = lead.length <= 100 && !/\bas well\b/i.test(lead) ? lead : '';
    const headline = title ? title.replace(/\.$/, '') : '';
    let summary = title === lead ? other || '' : lead;
    if (!headline && other && summary.length + other.length < 290) summary += ' ' + other;
    const watch = pool.find(s => s !== title && !summary.includes(s) && s.length <= 210
        && CAVEAT.test(s) && /\b(?:rain\w*|snow\w*|flood\w*|storm\w*|winds?|heat|temperatures?|ice|fog|timing|track)\b/i.test(s)
        && !/\b(?:its|this|that|their|these|those)\b/i.test(s)) || '';
    return { headline, summary, watch };
}
