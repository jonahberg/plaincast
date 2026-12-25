// ─── AFD parsing + plain-English translation ────────────────────────
// Ported from docs/js/app.js (the vanilla client). Pure functions only.
//
// FORK-DRIFT GUARD: parseSections, stripAIArtifacts, escapeHTML,
// stripNWSArtifacts, hasRealAlerts and reorderSections are code-identical
// to their docs/js/app.js originals and are locked by
// tests/shadcn-parity.test.js — edit them there and here together.
// translateToPlainEnglish and extractTakeaway intentionally differ (the
// timezone is a parameter instead of the app.js `currentOffice` global)
// and are covered behaviorally by tests/shadcn-afd.test.js instead.
//
// Imports are relative (not the @data alias) so the Bun test suite can
// load this module without Vite's resolver.

import { GLOSSARY, GLOSSARY_COMPILED } from '../../../docs/js/glossary.js';
import { FULL_ABBREVIATIONS } from '../../../docs/js/abbreviations.js';
import { SECTION_NAMES } from '../../../docs/js/offices.js';
import { formatInZone } from './format.js';

// Display keys for one product's section headers, in order, never two alike.
// A key is the SECTION_NAMES name, else the header in sentence case. Where
// sections would share one (JAX, OUN and HUN on Nov 18 2026: NEAR TERM and
// SHORT TERM are both "Short Term", so the edition's translation set could
// never be complete and one section's AI text was lost), the section the name
// belongs to keeps it (SHORT TERM keeps "Short Term"; else the first) and each
// other takes its own header in title case ("Near Term"), then an ordinal
// ("Aviation (2)"). A product without a repeat keeps exactly the keys it had,
// so stored translations keyed by them still match. The server imports the
// shadcn copy (api/_translatable.js); forked verbatim into docs/js/app.js and
// tests/helpers.js (parity-locked).
export function sectionDisplayKeys(rawKeys) {
    const name = (raw) => SECTION_NAMES[raw] || raw.charAt(0) + raw.slice(1).toLowerCase();
    const title = (raw) => raw.toLowerCase().replace(/(^|[\s\/(-])([a-z])/g, (m, before, c) => before + c.toUpperCase());
    const keys = rawKeys.map(name);
    const owner = new Map();
    keys.forEach((key, i) => {
        const prev = owner.get(key);
        if (prev === undefined || (title(rawKeys[prev]) !== key && title(rawKeys[i]) === key)) owner.set(key, i);
    });
    const used = new Set(owner.keys());
    return keys.map((key, i) => {
        if (owner.get(key) === i) return key;
        let own = title(rawKeys[i]);
        for (let n = 2; used.has(own); n++) own = `${title(rawKeys[i])} (${n})`;
        used.add(own);
        return own;
    });
}

export function parseSections(text) {
    // Remove header lines (product header, timestamps at very top)
    const lines = text.split('\n');
    const sections = [];
    let currentKey = null;
    let currentLines = [];
    let forecaster = '';

    for (const line of lines) {
        // Check for section headers: .SYNOPSIS..., .SHORT TERM (TDY-TUE)..., .LOX WATCHES/WARNINGS/ADVISORIES...
        // Case-insensitive + digit-tolerant so mixed-case (".Previous Discussion...")
        // and digit-bearing (".OUTLOOK FOR 18Z FRIDAY...") headers become their own
        // sections instead of being merged into the previous one. The negative
        // lookahead keeps inline ".KEY MESSAGE 1..." pseudo-headers inside the body.
        // Try with office prefix first (3-letter like LOX, SGX)
        const headerMatch = line.match(/^\.(?!KEY MESSAGE \d)[A-Za-z]{3}\s+([A-Za-z0-9\s\/]+?)(?:\s*(?:\([^)]*\)|\/[^/]*\/|,\s*(?:Issued|Updated)\b[^.]*))?\s*\.{2,3}/i)
            || line.match(/^\.(?!KEY MESSAGE \d)([A-Za-z0-9\s\/]+?)(?:\s*(?:\([^)]*\)|\/[^/]*\/|,\s*(?:Issued|Updated)\b[^.]*))?\s*\.{2,3}/i);
        if (headerMatch) {
            if (currentKey) {
                sections.push({ key: currentKey, text: currentLines.join('\n').trim() });
            }
            // The raw header for now: display keys are given per product
            // at the end (sectionDisplayKeys), so no two sections share one.
            currentKey = headerMatch[1].trim();
            currentLines = [line.replace(headerMatch[0], '').trim()];
            continue;
        }
        // Check for $$ delimiter (end of section / forecaster signature)
        if (line.trim() === '$$') {
            if (currentKey) {
                sections.push({ key: currentKey, text: currentLines.join('\n').trim() });
                currentKey = null;
                currentLines = [];
            }
            continue;
        }
        // Forecaster line
        if (line.match(/^&&$/)) continue;
        if (currentKey) {
            currentLines.push(line);
        }
        // Try to find forecaster
        const fMatch = line.match(/^\.?(?:Forecaster|FORECASTER)[:\s]+(.+)/i);
        if (fMatch) forecaster = fMatch[1].trim();
    }
    if (currentKey) {
        sections.push({ key: currentKey, text: currentLines.join('\n').trim() });
    }

    // Clean up: remove forecaster lines from section text, remove trailing &&
    for (const s of sections) {
        s.text = s.text.replace(/&&\s*$/, '').replace(/^\s*&&\s*/gm, '').trim();
        // Extract forecaster if embedded at end
        const fm = s.text.match(/\n\s*(?:Forecaster|FORECASTER)[:\s]*(.+)$/im);
        if (fm) {
            if (!forecaster) forecaster = fm[1].trim();
            s.text = s.text.replace(fm[0], '').trim();
        }
        // Strip bare forecaster signatures (short name on its own line at end of section)
        // Many NWS offices sign with just a name (e.g. "Doom", "Smith") before &&
        // Require a blank line before the name to avoid stripping wrapped forecast text
        const bareNameMatch = s.text.match(/\n\s*\n\s*([A-Za-z][A-Za-z .'-]{0,25})\s*$/);
        if (bareNameMatch) {
            const candidate = bareNameMatch[1].trim();
            // Must be short (≤3 words), not look like forecast content
            const words = candidate.split(/\s+/);
            // "Flooding possible." is weather, not a byline.
            if (words.length <= 3 && candidate.length <= 20 && !/[.]$/.test(candidate)
                && !/\b(?:snow|wind|rain|ice|flood\w*|storm\w*|hail|fog|heat|tornado\w*|warning|possible|likely|expected|today|tonight|none)\b/i.test(candidate)
                && words.every(word => /^[A-Z]/.test(word))) {
                if (!forecaster) forecaster = candidate;
                s.text = s.text.replace(bareNameMatch[0], '').trim();
            }
        }
    }

    const keys = sectionDisplayKeys(sections.map(s => s.key));
    sections.forEach((s, i) => { s.key = keys[i]; });

    return { sections, forecaster };
}

export function stripAIArtifacts(text) {
    if (!text) return '';
    let t = text;
    t = t.replace(/^#{1,3}\s+.*$/gm, '');     // ## headers, ### sub-headers
    t = t.replace(/^---+\s*$/gm, '');           // --- horizontal rules
    t = t.replace(/^`{3}[^\n]*$/gm, '');                     // strip fenced code block delimiters, keep enclosed text
    t = t.replace(/`{1,3}([^`\n]*)`{1,3}/g, '$1');         // inline backticks, keep content
    t = t.replace(/^\s*(?:[Kk][Ee][Yy]\s+)?[Mm]essage\s+\d+[.:]\s*/gm, ''); // "KEY Message 1." / "Key message 1:"
    t = t.replace(/\n{3,}/g, '\n\n');            // collapse excess newlines from removed lines
    return t.trim();
}

export function escapeHTML(text) {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function stripNWSArtifacts(text) {
    let t = text;
    t = t.replace(/for\s+zones?\s+[\d\->]+/gi, '');
    t = t.replace(/\(See\s+[A-Za-z]+\)/gi, '');
    t = t.replace(/\(\s*\)/g, '');
    t = t.replace(/\bCA\s*\.{1,3}\s*/g, '');
    t = t.replace(/\bPZ\s*\.{1,3}\s*/g, '');
    t = t.replace(/\b(?:See\s+)?(?:Lax|Cfw|Srf|Npw|Mww|Wsw|Ffa)[a-z]{2,8}\b\.?/gi, '');
    t = t.replace(/\.\s*\.\s*/g, '. ');
    t = t.replace(/\s{2,}/g, ' ');
    return t.trim();
}

const ALERT_PATTERN = /((?:High Wind (?:Watch|Warning)|Wind Advisory|Flood (?:Watch|Warning)|High Surf (?:Advisory|Warning)|Beach Hazards? Statement|Winter Storm (?:Watch|Warning)|Winter Weather Advisory|Small Craft Advisory|Gale Warning|Storm Warning|Red Flag Warning|Fire Weather Watch|Tornado (?:Watch|Warning)|Severe Thunderstorm (?:Watch|Warning)|Flash Flood (?:Watch|Warning)|Blizzard Warning|Ice Storm Warning|Freeze (?:Watch|Warning)|Frost Advisory|Dense Fog Advisory|Heat Advisory|Excessive Heat Warning|Extreme (?:Heat|Cold) Warning|Wind Chill (?:Watch|Warning|Advisory)|Tropical Storm (?:Watch|Warning)|Hurricane (?:Watch|Warning)|Rip Current Statement|Coastal Flood (?:Watch|Warning|Advisory|Statement))[^.]*\.?)/gi;

// True only when a watches/warnings section actually names an advisory.
export function hasRealAlerts(text) {
    if (!text) return false;
    return !!stripNWSArtifacts(text).match(ALERT_PATTERN);
}

// ─── Smart section ordering ──────────────────────────────────────
// Reorder sections based on context: alerts first when active,
// elevate Marine for coastal offices, Fire Weather for inland.
export function reorderSections(sections, office, hasAlerts) {
    const priority = {
        'Active Alerts': hasAlerts ? 0 : 99,
        'Synopsis': 1,
        'Messages': 1.5,
        'What has changed': 1.8,
        'Update': 1.9,
        'Near Term': 2,
        'Short Term': 2,
        'Discussion': 2,
        'Long Term': 3,
    };

    // Coastal offices: elevate Marine
    const coastalOffices = new Set(['LOX','SGX','MTR','STO','EKA','SEW','PQR','MFR','OKX','BOX','PHI','MFL','JAX','TBW','CHS','HFO']);
    if (coastalOffices.has(office)) {
        priority['Marine'] = 3.5;
        priority['Beaches'] = 3.6;
    }

    // Mountain/fire offices: elevate Fire Weather
    const fireOffices = new Set(['PSR','VEF','TWC','FGZ','BOU','BOI','MSO','RIW','LOX','SGX']);
    if (fireOffices.has(office)) {
        priority['Fire Weather'] = 3.5;
    }

    return [...sections].sort((a, b) => {
        const pa = priority[a.key] ?? 50;
        const pb = priority[b.key] ?? 50;
        return pa - pb;
    });
}

// URL-safe section element id (same scheme as the vanilla client).
export function sectionDomId(key) {
    return 'section-' + key.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
}

// Zulu (UTC) times → office-local clock times, for the instant regex
// translation shown before the AI arrives. Handles HHZ, HHMMZ, single-digit
// HZ and ranges ("6-9Z", "05-09z", "20z-22z", "15-18Z" — both ends
// converted). Each time resolves to its first occurrence at/after the
// issuance hour (a range's end at/after its start), so DST is taken from the
// right day. Invalid clock values and aviation tokens (DDHHMMZ stamps,
// 27015G25KT, P6SM, FL250) never match. Forked verbatim into docs/js/app.js
// and shadcn/src/lib/afd.js (tests/shadcn-parity.test.js).
export function zuluToLocal(text, tz, issuedAt) {
    const issued = issuedAt ? new Date(issuedAt) : null;
    const base = issued && !isNaN(issued.getTime()) ? issued : new Date();
    const floor = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), base.getUTCHours()));
    const parse = (tok) => {
        const h = parseInt(tok.length === 4 ? tok.substring(0, 2) : tok, 10);
        const m = tok.length === 4 ? parseInt(tok.substring(2), 10) : 0;
        return h > 23 || m > 59 ? null : { h, m };
    };
    const at = (t, notBefore) => {
        const d = new Date(Date.UTC(notBefore.getUTCFullYear(), notBefore.getUTCMonth(), notBefore.getUTCDate(), t.h, t.m));
        return d < notBefore ? new Date(d.getTime() + 86400000) : d;
    };
    const fmt = (d) => {
        const m = d.getUTCMinutes();
        try {
            return formatInZone(d, { hour: 'numeric', minute: m > 0 ? '2-digit' : undefined, timeZone: tz, timeZoneName: 'short' })
                .replace(/[  ]/g, ' ');
        } catch (e) {
            const stdOffsets = { 'America/New_York': -5, 'America/Detroit': -5, 'America/Indiana/Indianapolis': -5, 'America/Chicago': -6, 'America/Denver': -7, 'America/Phoenix': -7, 'America/Los_Angeles': -8, 'America/Anchorage': -9, 'Pacific/Honolulu': -10 };
            const offset = stdOffsets[tz] || -8;
            const localHr = (d.getUTCHours() + offset + 24) % 24;
            const ampm = localHr >= 12 ? 'PM' : 'AM';
            const hr12 = localHr === 0 ? 12 : localHr > 12 ? localHr - 12 : localHr;
            return `${hr12}${m > 0 ? ':' + String(m).padStart(2, '0') : ''} ${ampm}`;
        }
    };
    return text.replace(/\b(\d{4}|\d{1,2})(?:Z?\s*[-–]\s*(\d{4}|\d{1,2}))?Z\b/gi, (tok, a, b) => {
        const t1 = parse(a);
        const t2 = b === undefined ? null : parse(b);
        if (!t1 || (b !== undefined && !t2)) return tok;
        const start = at(t1, floor);
        const first = fmt(start);
        if (!t2) return first;
        const second = fmt(at(t2, start));
        const suffix = first.split(' ').pop();
        return second.endsWith(' ' + suffix)
            ? `${first.slice(0, -suffix.length - 1)}–${second}`
            : `${first}–${second}`;
    });
}

// Returns HTML (paragraphs, sub-headers, <strong> highlights). tz is the
// office IANA zone used for Zulu → local conversion (a parameter here; the
// vanilla client reads the `currentOffice` global instead).
export function translateToPlainEnglish(text, tz = 'America/Los_Angeles', issuedAt = null) {
    let t = text;

    t = t.replace(/\d{2}\/\d{3,4}\s*(?:AM|PM|Z)\.?\s*/gi, '');
    t = t.replace(/,?\s*see\s+the\s+[A-Z]{3,12}\s+(?:and\s+[A-Z]{3,12}\s+)?products?\s+for\s+more\s+details\.?/gi, '.');
    t = stripNWSArtifacts(t);
    t = t.replace(/\*{3}\s*([^*]+?)\s*\*{3}/g, '\n\n§§§$1§§§\n\n');
    t = t.replace(/\.(?:SHORT|LONG|NEAR)\s+TERM\s*\([^)]*\)\.\s*/gi, '');
    t = t.replace(/\.?\s*KEY\s+MESSAGE\s+\d+\s*\.{1,3}\s*/gi, '');
    t = t.replace(/\.{3,}/g, '. ');
    t = t.replace(/[ \t]{2,}/g, ' ');

    for (const [pat, rep] of FULL_ABBREVIATIONS) {
        t = t.replace(pat, rep);
    }

    // Zulu times → local (DST-aware), dated from the issuance time.
    t = zuluToLocal(t, tz, issuedAt);

    t = t.replace(/(\d{3})\s*dam\b/g, '$1-decameter');
    t = t.replace(/(\d{3,4})\s*mb\b/g, '$1 mb level');
    t = t.replace(/\b([A-Z]{5,})\b/g, (m) => {
        if (GLOSSARY[m]) return m;
        return m.charAt(0) + m.slice(1).toLowerCase();
    });
    t = t.replace(/^\.\s*/gm, '');
    t = t.trim();
    t = escapeHTML(t);

    // Bold pass: make key info skimmable (first occurrence only for words)
    const boldSeen = new Set();
    const boldFirst = (str, pattern) => str.replace(pattern, (m) => {
        const k = m.toLowerCase().trim();
        if (boldSeen.has(k)) return m;
        boldSeen.add(k);
        return `<strong>${m}</strong>`;
    });

    t = boldFirst(t, /\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/g);
    t = boldFirst(t, /\b(tonight|this morning|this afternoon|this evening|overnight|today)\b/gi);
    t = t.replace(/(\d{1,3})\s*(?:degrees?|°)\s*(?:F|fahrenheit)?/gi, '<strong>$1°</strong>');
    t = t.replace(/\b(\d{1,3})\s*(?:mph)\b/gi, '<strong>$1 mph</strong>');
    t = t.replace(/\b(\d+(?:\.\d+)?)\s*(?:to|-)\s*(\d+(?:\.\d+)?)\s*(inches?|")\b/gi,
        (_, a, b) => `<strong>${a}–${b}"</strong>`);
    t = t.replace(/\b(\d+(?:\.\d+)?)\s*(inches?|")\b/gi, '<strong>$1"</strong>');
    t = t.replace(/\b((?:a\s+)?half(?:\s+and\s+one)?\s+inch(?:\s+per\s+hour)?)\b/gi, '<strong>$1</strong>');
    t = boldFirst(t, /\b(severe thunderstorms?|flash flood(?:ing)?|debris flows?|damaging winds?|heavy (?:mountain )?snow|high surf|coastal flood(?:ing)?)\b/gi);
    t = boldFirst(t, /\b(small craft advisory|gale warning|winter storm (?:watch|warning)|flood watch|wind advisory|high wind watch|high surf advisory|beach hazards? statement)\b/gi);
    t = t.replace(/<strong><strong>/g, '<strong>');
    t = t.replace(/<\/strong><\/strong>/g, '</strong>');

    const blocks = t.split(/\n\s*\n+/).filter(b => b.trim());
    let html = '';
    for (const block of blocks) {
        const trimmed = block.trim();
        const subMatch = trimmed.match(/§§§\s*(.+?)\s*§§§\s*([\s\S]*)/);
        if (subMatch) {
            const title = subMatch[1].trim();
            const body = subMatch[2].trim();
            html += `<h3>${title}</h3>`;
            if (body) html += `<p>${body}</p>`;
        } else if (!trimmed.match(/^§§§/)) {
            html += `<p>${trimmed.replace(/\n/g, ' ')}</p>`;
        }
    }
    return html;
}

// Split raw AFD text into segments for React rendering with shadcn Tooltips:
// [{ type: 'text', text }, { type: 'jargon', text, tip }]. Replaces the
// HTML-string annotateText in app.js. `tip` is the RAW glossary definition
// (GLOSSARY_COMPILED.tipText is pre-HTML-escaped for the vanilla innerHTML
// path; React re-escapes, so using it here would double-escape).
export function annotateSegments(text) {
    const matches = [];
    for (const { key, regex } of GLOSSARY_COMPILED) {
        regex.lastIndex = 0;
        let m;
        while ((m = regex.exec(text)) !== null) {
            const start = m.index;
            const end = start + m[0].length;
            // Longest-key-first compile order: keep the first (longer) claim
            // on any overlapping span.
            if (!matches.some(x => start < x.end && end > x.start)) {
                matches.push({ start, end, text: m[0], tip: GLOSSARY[key] });
            }
        }
    }
    matches.sort((a, b) => a.start - b.start);

    const segments = [];
    let pos = 0;
    for (const m of matches) {
        if (m.start > pos) segments.push({ type: 'text', text: text.slice(pos, m.start) });
        segments.push({ type: 'jargon', text: m.text, tip: m.tip });
        pos = m.end;
    }
    if (pos < text.length) segments.push({ type: 'text', text: text.slice(pos) });
    return segments;
}

// Key takeaway: KEY MESSAGES verbatim, else two sentences of the synopsis
// (synopsisTakeaway below).
// Key Messages are usually a list — "- a\n\n- b" (LOT) or "1) a\n\n2) b"
// (OKX) — and collapsing whitespace ran them into one line. Returns
// { ordered, preamble, items, trailing } for a real list of 2+ items, else
// null (plain prose stays a paragraph). Numbered markers must count up from
// 1, so a wrapped line that merely starts with a number ("70. Then…") is
// read as a continuation, not a new item.
const BULLET_MARKER = /^\s*[-*•]\s+/;
const NUMBER_MARKER = /^\s*\(?(\d{1,2})[).]\s+/;

export function splitTakeawayItems(text) {
    const lines = String(text || '').split('\n');
    const items = [];
    const preamble = [];
    const trailing = [];
    let current = null;
    let ordered = null;
    let blankSince = false;
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) { blankSince = true; continue; }
        const bullet = line.match(BULLET_MARKER);
        const num = line.match(NUMBER_MARKER);
        const numberOk = num && ordered !== false && Number(num[1]) === items.length + (current !== null ? 1 : 0) + 1;
        const bulletOk = bullet && ordered !== true;
        if (numberOk || bulletOk) {
            // A paragraph between two items belongs to the earlier one.
            if (current !== null) items.push(trailing.length ? `${current} ${trailing.join(' ')}` : current);
            ordered = Boolean(numberOk);
            current = line.slice((numberOk ? num : bullet)[0].length).trim();
            trailing.length = 0;
        } else if (current !== null && !blankSince && !trailing.length) {
            current += ` ${trimmed}`;
        } else if (current !== null) {
            trailing.push(trimmed);
        } else {
            preamble.push(trimmed);
        }
        blankSince = false;
    }
    if (current !== null) items.push(current);
    if (items.length < 2) return null;
    // Text after the list that isn't a continuation belongs to no item.
    return { ordered, preamble: preamble.join(' '), items, trailing: trailing.join(' ') };
}

function takeawayInline(text, tz) {
    const flat = text.replace(/\.{2,}/g, '. ').replace(/\s+/g, ' ').trim();
    return stripAIArtifacts(translateToPlainEnglish(flat, tz).replace(/<\/?p>/g, ''));
}

// The synopsis fallback (no Key Messages): at most two of the forecaster's
// own sentences, verbatim and in order. Rule:
//   - Clean first: the issuance stamp a section opens with ("18/104 PM.")
//     and "Issued at …" are not sentences. (The stamp used to count as
//     sentence one, then translateToPlainEnglish deleted it, so offices
//     like LOX showed a single sentence.) Sentences end at . ! or ? before
//     a space, so "0.75 inches" stays whole.
//   - When the opening sentence names no hazard, lead with the first of the
//     first three sentences that does — a hazard or impact word (storms,
//     flooding, gusty winds, heavy or mountain snow, high surf, heat, fire,
//     a watch/warning/advisory, "significant impacts"…) in a sentence that
//     is not winding it down ("diminishing", "below advisory", "is low",
//     "no", "not").
//   - Start one sentence earlier when the hazard sentence leans on the one
//     before it ("This…", "also", "the second storm") or is the last one;
//     if that sentence leans back too, keep the opening two.
//   - A section that opens with an inline "Key Messages:" list keeps the
//     forecaster's own order.
// Forked verbatim into docs/js/app.js and tests/helpers.js (parity-locked).
export function synopsisTakeaway(text) {
    const HAZARD = /\b(?:thunder\w*|t-?storms?|lightning|tornado\w*|waterspouts?|funnel clouds?|hail\w*|severe|storms?|flood\w*|inundation|(?:heavy|widespread|significant|excessive|torrential|soaking|prolonged) (?:\w+ )?(?:rain\w*|snow\w*|precipitation|showers|downpours)|inch(?:es)? of (?:new )?(?:rain|snow)|atmospheric rivers?|debris flows?|mud ?slides?|land ?slides?|rock ?slides?|burn scars?|avalanche\w*|blizzard\w*|whiteouts?|snow squalls?|(?:mountain|accumulating|lake[- ]effect|pass[- ]level|wet) snow\w*|snow(?:fall)? accumulations?|freeze|freezing (?:rain|drizzle|fog|spray|temperatures)|below freezing|sleet|ice|icy|gusty|gusts?|(?:strong|high|damaging) (?:\w+ )?winds?|damag\w*|(?:extreme|excessive|dangerous|record) heat|heat (?:advisory|warning|risk|index)|heat ?waves?|(?:very|dangerously|extremely) hot|(?:extreme|bitter(?:ly)?|dangerous(?:ly)?) cold|arctic (?:air|blast|outbreak)|wind chills?|frost|record(?:s|-breaking)?|(?:high|large|big|dangerous) (?:\w+ )?(?:surf|swells?|waves|breakers)|(?:hazardous|rough|high|steep|dangerous) seas|rip currents?|sneaker waves?|storm surge|king tides?|high tides?|gales?|hurricane\w*|tropical (?:storms?|depressions?|cyclones?)|typhoons?|dense fog|blowing (?:dust|snow)|dust storms?|haboobs?|smoke|air quality|fire\w*|red flag|warnings?|watch(?:es)?|advisor(?:y|ies)|hazard\w*|dangerous|life[- ]threatening|(?:significant|major|high) impacts?|high[- ]impact|impactful)\b/i;
    const FADING = /\b(?:diminish\w*|decreas\w*|taper\w*|weaken\w*|subsid\w*|eas(?:e|es|ing)|expir\w*|cancel\w*|below (?:advisory|warning)|no longer|no|not|unlikely|(?:is|are|remains?|stays?) low)\b/i;
    const LEANS_BACK = /^(?:this|these|that|those|it|its|they|their|additionally|otherwise|however|meanwhile|then|but|and|along with|in addition)\b|^(?:\S+\s+){0,3}of (?:these|those|this|that)\b|\b(?:also|as well)\b|\bthe (?:second|third|latter|former)\b/i;
    let t = String(text || '')
        .replace(/^\s*(?:\d{1,2}\/\d{3,4}\s*(?:AM|PM|Z)?\.?\s*)+/i, '')
        .replace(/^\s*Issued at \d.+?\d{4}\s*/i, '');
    t = t.replace(/\.{2,}/g, '. ').replace(/\s+/g, ' ').trim();
    const sentences = t.match(/\S[\s\S]*?[.!?]+(?=\s|$)/g);
    if (!sentences) return t.substring(0, 200);
    const names = s => HAZARD.test(s) && !FADING.test(s);
    let lead = 0;
    if (!/^key messages?\b/i.test(t) && !names(sentences[0])) {
        const i = sentences.slice(0, 3).findIndex(names);
        if (i > 0) {
            lead = i;
            if (lead === sentences.length - 1 || LEANS_BACK.test(sentences[lead])) lead--;
            if (lead > 0 && LEANS_BACK.test(sentences[lead])) lead = 0;
        }
    }
    return sentences.slice(lead, lead + 2).join(' ');
}

// The section the takeaway comes from: Key Messages, else the synopsis, the
// discussion or the first section. One rule for the page (extractTakeaway)
// and the server's lede for share cards and RSS (api/_afd-sections.js
// extractLede, which imports the shadcn copy). Forked verbatim into
// docs/js/app.js and tests/helpers.js (parity-locked).
export function takeawaySection(sections) {
    return sections.find(s => s.key === 'Messages')
        || sections.find(s => s.key === 'Synopsis')
        || sections.find(s => s.key === 'Discussion')
        || sections[0]
        || null;
}

export function extractTakeaway(sections, tz) {
    const source = takeawaySection(sections);
    if (!source) return '';
    const messagesSection = source.key === 'Messages' ? source : null;
    if (messagesSection) {
        const list = splitTakeawayItems(messagesSection.text);
        if (list) {
            const tag = list.ordered ? 'ol' : 'ul';
            const lis = list.items.map(item => `<li>${takeawayInline(item, tz)}</li>`).join('');
            const pre = list.preamble ? `<p>${takeawayInline(list.preamble, tz)}</p>` : '';
            const post = list.trailing ? `<p>${takeawayInline(list.trailing, tz)}</p>` : '';
            return `${pre}<${tag} class="takeaway-list">${lis}</${tag}>${post}`;
        }
        return takeawayInline(messagesSection.text, tz);
    }
    const takeaway = synopsisTakeaway(source.text);
    return stripAIArtifacts(translateToPlainEnglish(takeaway, tz).replace(/<\/?p>/g, ''));
}
