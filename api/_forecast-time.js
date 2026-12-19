// Time and calendar rules shared by the office translator and National Desk.
import { OFFICE_TIMEZONES } from '../docs/js/offices.js';
import { HEADER_STAMP_RE, ISSUED_LINE_RE, stripHeaderStamp } from '../docs/js/untranslatable.js';
import { formatInZone, shortZoneName } from '../shadcn/src/lib/format.js';

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function ordinal(day) {
    const mod100 = day % 100;
    if (mod100 >= 11 && mod100 <= 13) return `${day}th`;
    const mod10 = day % 10;
    if (mod10 === 1) return `${day}st`;
    if (mod10 === 2) return `${day}nd`;
    if (mod10 === 3) return `${day}rd`;
    return `${day}th`;
}

export function getSafeIssueDate(issuanceTime) {
    const parsed = issuanceTime ? new Date(issuanceTime) : new Date();
    return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function getLocalDateParts(issueDate, timeZone) {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: 'long',
        day: 'numeric',
    }).formatToParts(issueDate);

    return {
        year: Number(parts.find(part => part.type === 'year')?.value),
        monthName: parts.find(part => part.type === 'month')?.value || 'January',
        day: Number(parts.find(part => part.type === 'day')?.value),
    };
}

export function getTranslationCalendarContext(office, issuanceTime) {
    const timeZone = OFFICE_TIMEZONES[office] || 'America/Los_Angeles';
    const issueDate = getSafeIssueDate(issuanceTime);
    const localIssueTime = formatInZone(issueDate, {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZone,
        timeZoneName: 'short',
    });

    const { year, monthName, day } = getLocalDateParts(issueDate, timeZone);
    const monthIndex = new Date(`${monthName} 1, ${year}`).getMonth();
    const lastDayOfMonth = new Date(year, monthIndex + 1, 0).getDate();
    const nextMonthName = new Intl.DateTimeFormat('en-US', { month: 'long' })
        .format(new Date(year, monthIndex + 1, 1));

    return {
        timeZone,
        localIssueTime,
        localDateLabel: `${monthName} ${day}, ${year}`,
        monthBoundaryExample: `If the source says "${ordinal(lastDayOfMonth)} and 1st", that means ${monthName} ${lastDayOfMonth} and ${nextMonthName} 1 for this forecast.`,
    };
}

// Deterministically annotate Zulu clock times with the office's local time
// before the model sees them ("VCSH through 15Z" → "VCSH through 15Z (10 AM
// CDT)"). Haiku converting Zulu itself got it wrong in prod (LOT, Sep 25 2026:
// 15Z rendered as "3 PM").
//
// Forms (Sep 28 2026 audit; upper- or lowercase z): HZ / HHZ / HHMMZ, ranges H-HZ / HH-HHZ /
// HHMM-HHMMZ (both ends annotated: "6-9Z (1-4 AM CDT Tue)"), and a DD/ day
// prefix ("29/12Z", "29/12-18Z") that pins the UTC day. DDHHMMZ stamps, 3-digit
// tokens, TAF DDHH/DDHH ranges and wind/visibility/flight-level groups
// (27015G25KT, P6SM, FL250 — no trailing Z, or glued to letters) never match.
//
// The instant is the FIRST occurrence of that UTC clock time at-or-after the
// issuance (not on the issuance's UTC date), so an afternoon "00Z" is this
// evening and DST/day rollover come out right. One exception, measured on the
// 68 live AFDs of Sep 28 2026: tokens up to 1 h BEFORE issuance were all past
// references ("12Z TAFS", "until 11Z" in a 1150Z product — the aviation text
// is written before the AFD goes out), while those 1-6 h before were mostly
// future ("06-08Z tonight"). So the search starts 1 h before issuance. A
// range end is the first occurrence at-or-after its start ("20-06Z" crosses
// midnight). A TAF cycle label names the current or next cycle, which may sit
// hours either side of issuance ("(12Z TAF Issuance)" in a 1357Z product;
// "/00Z TAFS/" in a 2030Z one), so it resolves to the NEAREST occurrence
// instead.
//
// The weekday (Nov 18 2026). That instant gives the right CLOCK time either
// way, but not always the right DAY: past references look like future ones.
// LOX, issued 21:42Z Wed: the observation "At 1717Z at KLAX" was labelled
// "(9:17 AM PST Thu)" and the AI wrote "9:17 AM Thursday". HGX, issued 23:36Z
// Wed (its Discussion written at 18:01Z): the model runs "06z"/"12z" became
// "(12 AM CST Thu)"/"(6 AM CST Thu)" and the AI wrote "the 12 AM Thursday run
// of the GFS". BOU Fire Weather, written 19:39Z, issued 00:02Z: "around 21Z"
// (that afternoon) became Thursday. So in office mode a weekday is printed
// only when the TEXT fixes the day: a DD/ prefix, a full weekday name written
// right after the token ("00Z Friday"; see weekdayPins below), or a TAF cycle
// label. A bare token gets the clock and zone only ("(9:17 AM PST)"), and the
// prompt says that with no weekday the day comes from the surrounding text,
// or is not named. A missing weekday is acceptable; a wrong one is not.
const ZULU_RE = /(?<![\w.])(?:(\d{1,2})\/)?(\d{4}|\d{1,2})(?:[-\u2013](\d{4}|\d{1,2}))?Z\b(?!\s*\()/gi;
const ZULU_LOOKBACK_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// 24Z / 2400Z is the END of its UTC day ("18-24Z", JAX Aviation, Nov 18
// 2026): the clock of 00Z, flagged `eod` so a day it names (a DD/ prefix, a
// weekday, the start of its range) is the day it ends.
function parseZuluClock(tok) {
    const h = Number(tok.length === 4 ? tok.slice(0, 2) : tok);
    const m = tok.length === 4 ? Number(tok.slice(2)) : 0;
    if (h === 24 && m === 0) return { h: 0, m: 0, eod: true };
    return h > 23 || m > 59 ? null : { h, m };
}

// A single aviation paragraph can contain dozens of Zulu tokens. Cache
// the formatter per office zone, never its result (DST can change mid-range).
const clocks = new Map();

export function localParts(date, timeZone) {
    let clock = clocks.get(timeZone);
    if (!clock) {
        clock = new Intl.DateTimeFormat('en-US', {
            timeZone, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
            hour: 'numeric', minute: '2-digit', hour12: true, timeZoneName: 'short',
        });
        clocks.set(timeZone, clock);
    }
    const parts = {};
    for (const p of clock.formatToParts(date)) parts[p.type] = p.value;
    return {
        clock: parts.minute === '00' ? parts.hour : `${parts.hour}:${parts.minute}`,
        ampm: (parts.dayPeriod || '').toUpperCase(),
        // Intl returns offsets for Guam and American Samoa. Use the
        // shared NWS spelling there, and reuse the formatted zone elsewhere.
        tz: parts.timeZoneName.startsWith('GMT') ? shortZoneName(date, timeZone) : parts.timeZoneName,
        weekday: parts.weekday,
        dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    };
}

// Options:
//   timeZone      an explicit IANA zone instead of the office's (the National
//                 Desk is national, so it annotates in America/New_York).
//   weekdayPins   a weekday written right after the token ("by 12Z Friday",
//                 SPC's habit) pins its UTC day, the way a DD/ prefix does.
//                 Without it, "12Z Friday" in a Thursday-night product is
//                 annotated as Thursday morning. The annotation then follows
//                 the weekday and always names the local day:
//                 "12Z Friday (7 AM EST Fri)", "00Z Friday (7 PM EST Thu)".
//   inferWeekday  a bare token (no DD/, no pin, not a TAF label) is labelled
//                 with the weekday of its instant when that local date differs
//                 from the issuance's: the rule that put "Thu" on LOX's 1717Z.
// Defaults by mode. Office mode (no explicit timeZone: /api/translate and
// translate-issuance, which pass no options) pins a full weekday name in any
// case, and a CAPITALISED abbreviation (Mon, Tue, Tues, Wed, Thu, Thur, Thurs,
// Fri, Sat, Sun, or the same in capitals): SGX Aviation, Nov 18 2026, reached
// the model as "after 00Z (4 PM PST) Fri" and the AI wrote "after 4 PM
// Friday"; 00Z Friday is 4 PM PST Thursday. It does not pin a lowercase one
// ("18Z sat imagery" is satellite), a Sat or Sun followed by a satellite or
// data word ("18Z Sat imagery shows"), a weekday followed by a part of day
// ("06Z Friday night" is Friday night local, i.e. Saturday 06Z: the text
// names the day, the annotation gives the clock), and it never infers. A
// capitalised Sun before other words pins ("12Z Sun model run" is Sunday's
// run; its local label is right whichever week it was). An unpinned weekday
// keeps its place after the annotation ("18Z (12 PM CST) sat imagery").
// Explicit-zone mode (the National Desk) keeps its earlier rules: any weekday
// form pins when asked, inferred weekdays, because its prompt
// (api/national-lede.js) still says "no weekday means the issuance's day".
const ZULU_WEEKDAY = 'Sun(?:day)?|Mon(?:day)?|Tue(?:s(?:day)?)?|Wed(?:nesday)?|Thu(?:r(?:s(?:day)?)?)?|Fri(?:day)?|Sat(?:urday)?';
// The trailing lookaheads keep an already-annotated "12Z Friday (...)" whole.
const zuluWeekdayRe = (alt) => new RegExp(
    `(?<![\\w.])(?:(\\d{1,2})\\/)?(\\d{4}|\\d{1,2})(?:[-\\u2013](\\d{4}|\\d{1,2}))?Z\\b`
    + `(?:[ \\t]+(${alt})\\b(?!\\s*\\())?(?!\\s*\\()(?![ \\t]+(?:${alt})\\b\\s*\\()`, 'gi');
const ZULU_WEEKDAY_RE = zuluWeekdayRe(ZULU_WEEKDAY);
// Office mode: the same token, but a weekday is taken unless the ANNOTATOR's
// own output follows it ("(4 PM PST Thu)", "(1-4 AM CDT)"), so a
// forecaster's parenthesis after the weekday ("06Z Sat (30% chance)") does
// not leave the token unannotated with a bare UTC weekday after it. With no
// weekday, any parenthesis still means the token is already explained.
const ZULU_ANNOTATION = '\\(\\d{1,2}(?::\\d{2})?(?:[ \\t]*[AP]M)?(?:-\\d{1,2}(?::\\d{2})?)?[ \\t]*[AP]M\\b';
const ZULU_OFFICE_RE = new RegExp(
    `(?<![\\w.])(?:(\\d{1,2})\\/)?(\\d{4}|\\d{1,2})(?:[-\\u2013](\\d{4}|\\d{1,2}))?Z\\b`
    + `(?:[ \\t]+(${ZULU_WEEKDAY})\\b(?!\\s*${ZULU_ANNOTATION})|(?!\\s*\\())`
    + `(?![ \\t]+(?:${ZULU_WEEKDAY})\\b\\s*${ZULU_ANNOTATION})`, 'gi');
const WEEKDAY_PREFIX = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const PART_OF_DAY_AFTER_RE = /^[ \t]+(?:morning|afternoon|evening|night|overnight)\b/i;
// Office mode: which weekday words after a token pin it (see above).
const FULL_WEEKDAY_RE = /^(?:Sun|Mon|Tues|Wednes|Thurs|Fri|Satur)day$/i;
const CAPITALISED_ABBREV_RE = /^(?:Sun|Mon|Tues?|Wed|Thu(?:rs?)?|Fri|Sat|SUN|MON|TUES?|WED|THU(?:RS?)?|FRI|SAT)$/;
// Satellite and display nouns, and what imagery does ("shows"). Not weather
// words: "after 00Z Sun winds become westerly" is Sunday.
const SAT_SUN_DATA_AFTER_RE = /^[ \t]+(?:imagery|images?|loops?|pics?|pictures?|photos?|data|derived|retrievals?|estimates?|animations?|presentation|channels?|scans?|shows?|showed|showing|depicts?|depicted|reveals?|revealed|indicates?|indicated|suggests?|suggested)\b/i;
function officePin(wdName, after) {
    if (FULL_WEEKDAY_RE.test(wdName)) return true;
    if (!CAPITALISED_ABBREV_RE.test(wdName)) return false;
    return !(/^s(?:at|un)$/i.test(wdName) && SAT_SUN_DATA_AFTER_RE.test(after));
}

export function annotateZuluTimes(text, office, issuanceTime, { timeZone: zoneOverride, weekdayPins, inferWeekday } = {}) {
    const timeZone = zoneOverride || OFFICE_TIMEZONES[office];
    if (!timeZone || typeof text !== 'string' || !/\dZ/i.test(text)) return text;
    const officeMode = !zoneOverride;
    const pins = weekdayPins ?? officeMode;
    const infer = inferWeekday ?? !officeMode;
    const base = getSafeIssueDate(issuanceTime);
    const issueDateKey = localParts(base, timeZone).dateKey;
    const y = base.getUTCFullYear(), mo = base.getUTCMonth(), d0 = base.getUTCDate();

    const firstAtOrAfter = ({ h, m }, notBefore) => {
        let t = Date.UTC(y, mo, d0, h, m) - DAY_MS;
        while (t < notBefore) t += DAY_MS;
        return t;
    };
    const nearest = ({ h, m }) => {
        const b = base.getTime();
        return [-1, 0, 1].map(off => Date.UTC(y, mo, d0 + off, h, m))
            .reduce((best, t) => (Math.abs(t - b) < Math.abs(best - b) ? t : best));
    };
    const onDayOfMonth = ({ h, m, eod }, dom) => {
        // The nearest UTC date with that day-of-month (a DD/ prefix names it);
        // 24Z is the end of that date.
        for (const off of [0, 1, -1, 2, -2, 3, -3, 4, 5, 6, 7, 8, 9, 10]) {
            const day = Date.UTC(y, mo, d0 + off);
            if (new Date(day).getUTCDate() === dom) return Date.UTC(y, mo, d0 + off, h, m) + (eod ? DAY_MS : 0);
        }
        return null;
    };
    // The first UTC instant at that clock time on the named UTC weekday, from
    // the same 1 h lookback as an unpinned token (24Z: the end of that day).
    const onWeekday = ({ h, m, eod }, wd) => {
        const dayOf = (t) => new Date(t - (eod ? DAY_MS : 0)).getUTCDay();
        let t = firstAtOrAfter({ h, m }, base.getTime() - ZULU_LOOKBACK_MS);
        for (let i = 0; i < 7 && dayOf(t) !== wd; i++) t += DAY_MS;
        return t;
    };
    // A range's end: the first occurrence at or after its start, or for 24Z
    // the end of the start's UTC day ("18-24Z", "00-24Z").
    const rangeEnd = (c2, start) => {
        if (!c2.eod) return firstAtOrAfter(c2, start);
        const s = new Date(start);
        return Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate() + 1);
    };
    // withDay: the day is known, so print the weekday where the local date
    // is not the issuance's.
    const label = (p, withDay) => `${p.clock} ${p.ampm} ${p.tz}`
        + (withDay && p.dateKey !== issueDateKey ? ` ${p.weekday}` : '');

    const re = !pins ? ZULU_RE : (officeMode ? ZULU_OFFICE_RE : ZULU_WEEKDAY_RE);
    return text.replace(re, (tok, dd, t1, t2, ...rest) => {
        // ZULU_WEEKDAY_RE has one more capture group (the weekday) than ZULU_RE.
        const [wdName, offset, whole] = pins ? rest : [undefined, ...rest];
        const c1 = parseZuluClock(t1);
        const c2 = t2 === undefined ? null : parseZuluClock(t2);
        if (!c1 || (t2 !== undefined && !c2)) return tok;
        const dom = dd === undefined ? null : Number(dd);
        if (dom !== null && (dom < 1 || dom > 31)) return tok;
        const after = whole.slice(offset + tok.length);
        // Office mode: a weekday that does not pin ("06Z Friday night", "18Z
        // sat imagery") stays after the annotation ("06Z (12 AM CST) Friday
        // night").
        const unpinned = officeMode && wdName !== undefined
            && (PART_OF_DAY_AFTER_RE.test(after) || !officePin(wdName, after));
        const wd = wdName === undefined || unpinned ? -1 : WEEKDAY_PREFIX.indexOf(wdName.slice(0, 3).toLowerCase());
        const pinned = wd !== -1 && dom === null;
        const tafLabel = /^\s*TAFS?\b/i.test(after);
        // The text fixes the day (DD/, a pinned weekday, a TAF cycle label),
        // or the caller asked for the inferred weekday (National Desk).
        const knownDay = dom !== null || pinned || tafLabel || infer;
        const start = (dom !== null ? onDayOfMonth(c1, dom) : null)
            ?? (pinned ? onWeekday(c1, wd) : null)
            ?? (tafLabel ? nearest(c1) : firstAtOrAfter(c1, base.getTime() - ZULU_LOOKBACK_MS));
        const p1 = localParts(new Date(start), timeZone);
        let local;
        if (!c2) {
            local = pinned ? `${p1.clock} ${p1.ampm} ${p1.tz} ${p1.weekday}` : label(p1, knownDay);
        } else {
            const p2 = localParts(new Date(rangeEnd(c2, start)), timeZone);
            if (p1.tz === p2.tz && p1.dateKey === p2.dateKey) {
                const span = p1.ampm === p2.ampm
                    ? `${p1.clock}-${p2.clock} ${p1.ampm}`
                    : `${p1.clock} ${p1.ampm}-${p2.clock} ${p2.ampm}`;
                local = `${span} ${p1.tz}` + (pinned || (knownDay && p1.dateKey !== issueDateKey) ? ` ${p1.weekday}` : '');
            } else {
                local = `${label(p1, knownDay)}-${label(p2, knownDay)}`;
            }
        }
        if (!unpinned) return `${tok} (${local})`;
        const zulu = tok.slice(0, tok.length - wdName.length).replace(/[ \t]+$/, '');
        return `${zulu} (${local})${tok.slice(zulu.length)}`;
    });
}

// The section's leading stamp ("11/220 PM.") and "Issued at ..." line leave
// the PROMPT only (the cache key and AFD verification keep the exact text).
// The regexes and stripHeaderStamp live in docs/js/untranslatable.js, whose
// short-section rule counts words without them; re-exported here for the
// callers that always imported them from this module.
export { stripHeaderStamp };

// When the section itself was written, for the prompt's reference block
// (Nov 18 2026). The stamps above leave the model input, but a section is
// often older than its product (27 of 53 measured header lines were written
// 3+ h before it): a section written at 10 PM Tuesday that says "tonight",
// inside a product issued at 3 AM Wednesday, means Tuesday night. Reads the
// same header shapes stripHeaderStamp removes, plus the LOX Zulu stamp
// ("18/1736Z.", which stays in the input with its local time). Returns the
// reference line's text, or null when the section has no stamp. Every part of
// it comes from a regex-matched stamp (digits, AM/PM, zone, day and month
// abbreviations), so client-sent text cannot put anything else in the prompt.
const STAMP_PARTS_RE = /(\d{1,2})\/(\d{3,4})\s*(AM|PM)\b/gi;
const ZULU_HEADER_STAMP_RE = /^\s*(\d{1,2})\/(\d{2})(\d{2})Z\b/;
const WRITTEN_RELATIVE = 'relative words such as "tonight" and "tomorrow" in this section are relative to that time, not to the AFD issuance time';
const LONG_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function sectionWrittenTime(text, office, issuanceTime) {
    if (typeof text !== 'string' || !text) return null;
    const timeZone = OFFICE_TIMEZONES[office] || 'America/Los_Angeles';
    const base = getSafeIssueDate(issuanceTime);
    const [y, m, d] = localParts(base, timeZone).dateKey.split('-').map(Number); // local issue date
    const stamp = HEADER_STAMP_RE.exec(text);
    const issued = ISSUED_LINE_RE.exec(stamp ? text.slice(stamp[0].length) : text);
    if (issued) return `This section was written: ${issued[2].replace(/[ \t]+/g, ' ')} (${WRITTEN_RELATIVE})`;
    if (stamp) {
        // "18/104 PM" = the 18th at 1:04 PM local. The latest stamp if several.
        // Only the decoded reading goes to the model, never the raw token:
        // on Nov 11 2026 the model read "11/220 PM" as "November 22".
        const [, dd, hm, ampm] = [...stamp[0].matchAll(STAMP_PARTS_RE)].pop();
        const dom = Number(dd), h = Number(hm.slice(0, -2)), min = hm.slice(-2);
        // The issue date's month, or the month before for a day number ahead
        // of it ("30/1045 PM" in a December 1 product).
        const t = Date.UTC(y, m - 1 - (dom > d + 1 ? 1 : 0), dom);
        if (dom < 1 || h < 1 || h > 12 || Number(min) > 59 || new Date(t).getUTCDate() !== dom) {
            return null; // undecodable stamp: say nothing rather than hand the model a token it can misread
        }
        const day = `${WEEKDAYS[new Date(t).getUTCDay()]}, ${LONG_MONTHS[new Date(t).getUTCMonth()]} ${dom}`;
        return `This section was written: ${day} at ${h}:${min} ${ampm.toUpperCase()} local time (${WRITTEN_RELATIVE})`;
    }
    const z = ZULU_HEADER_STAMP_RE.exec(text);
    if (z) {
        const [, dd, hh, mm] = z;
        const dom = Number(dd);
        let t = null;
        // The nearest UTC date with that day of month, as annotateZuluTimes reads a DD/ prefix.
        for (const off of [0, -1, 1, -2, 2, -3, 3]) {
            const u = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + off, Number(hh), Number(mm));
            if (new Date(u).getUTCDate() === dom) { t = u; break; }
        }
        if (t === null || Number(hh) > 23 || Number(mm) > 59) {
            return null;
        }
        const local = formatInZone(new Date(t), {
            timeZone, weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
        }).replace(/[  ]/g, ' ');
        return `This section was written: ${local} (${WRITTEN_RELATIVE})`;
    }
    return null;
}
