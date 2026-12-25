import { OFFICE_TIMEZONES } from '../docs/js/offices.js';
import { getSafeIssueDate, localParts, WEEKDAYS } from './_forecast-time.js';

// ── Output guard ─────────────────────────────────────────────────────
// Deterministic check on model output, applied before caching in both AI
// endpoints. LOX, Nov 11 2026: "Sunday, November 22 should be..." and "Note
// that the source text reads ..." both reached readers. Returns the input
// string unchanged unless an invalid date pair or an aside matched.
const MONTH_INDEX = {
    January: 0, Jan: 0, February: 1, Feb: 1, March: 2, Mar: 2, April: 3, Apr: 3,
    May: 4, June: 5, Jun: 5, July: 6, Jul: 6, August: 7, Aug: 7,
    September: 8, Sept: 8, Sep: 8, October: 9, Oct: 9, November: 10, Nov: 10,
    December: 11, Dec: 11,
};
const MONTH_ALT = Object.keys(MONTH_INDEX).sort((a, b) => b.length - a.length).join('|');
const WEEKDAY_ALT = WEEKDAYS.join('|');
const DAY_NUM = '(?:[12]\\d|3[01]|0?[1-9])';
const ORDINAL = '(?:st|nd|rd|th)?';
const YEAR_TAIL = '(?:,?\\s+20\\d{2}\\b)?';
const BOLD = '(?:\\*\\*)?';
// The first date: "November 22", "Nov. 22nd", "November 22, 2026".
const FIRST_DATE = `${BOLD}(?:${MONTH_ALT})\\.?\\s+\\d{1,2}${ORDINAL}\\b${YEAR_TAIL}${BOLD}`;
// A later day of a range or list: "19", "December 1", "**20**".
const MORE_DAY = `${BOLD}(?:(?:${MONTH_ALT})\\.?\\s+)?${DAY_NUM}${ORDINAL}`;
// Two kinds of link between days. A dash or slash touching both numbers
// ("19–20", "19-20", "19/20") is range syntax: the day after it only has to
// be a day, not a quantity or a time (DAY_END).
const TIGHT_LINK = '[–/-]';
// A word ("and", "through", "to", "or"), an em dash or a spaced dash ("19 –
// 20", "19 — 2 rounds of storms") is ordinary prose too, so the day after it
// counts only where the clause ends or goes on as it would after a date
// (CLAUSE_END). "and 24 hours", "— 2 rounds" and "to 25 mph" stay prose.
const LOOSE_LINK = '(?:,?[ \\t]+(?:and|or|through|thru|to|into|until|till|&)[ \\t]+|[ \\t]*—[ \\t]*|[ \\t]+[–-][ \\t]*|[ \\t]*[–-][ \\t]+)';
// After a tight link: not a letter or clock time ("10:30"), not a compound
// ("24-hour"), not a unit or count ("25 mph", "2 inches", "6 hours") and not
// a second number ("1-2 inches"). Those make the number a quantity or a time,
// and the expression stops at the first date as it always has.
const DAY_END = '(?!\\w|:\\d|\\.\\d|-[A-Za-z]|[ \\t]*(?:%|°|percent\\b|mph\\b|knots?\\b|kts?\\b|kt\\b|degrees?\\b|inch(?:es)?\\b|feet\\b|foot\\b|ft\\b|miles?\\b|cm\\b|mm\\b|[AaPp]\\.?[Mm]\\b|noon\\b|midnight\\b|(?:hours?|hrs?|days?|nights?|weeks?|minutes?|mins?)\\b|(?:to|or|-|–|—)[ \\t]*\\d))';
// After a loose link: the clause ends (punctuation, line end, bold close) or
// goes on with a word that follows a date ("Thursday, November 19 and 20
// look dry", "... 19 and 20 with rain").
const CLAUSE_END = '(?=\\**(?:[ \\t]*(?:[,;!?)\\n]|[.:](?!\\d)|$)|[ \\t]+(?:look|looks|will|would|could|should|may|might|can|is|are|was|were|bring|brings|see|sees|stay|stays|remain|remains|turn|turns|with|as|when|before|after|then|but|in|at|on|for|from|across|over|along|near|during|while|that|which|where)\\b))';
// The clause ends here: punctuation (not a decimal point or a clock
// colon), a line end or the end of the text, after any bold close.
const CLAUSE_ENDS_RE = /^\**[ \t]*(?:[,;!?)\n]|[.:](?!\d)|$)/;
// " and 19", "–19", " through December 1", "/20", ", 19 and 20".
const DATE_MORE = `(?:,[ \\t]*${MORE_DAY}(?!\\w|:\\d))*(?:${TIGHT_LINK}${MORE_DAY}${DAY_END}|${LOOSE_LINK}${MORE_DAY}${CLAUSE_END})${YEAR_TAIL}${BOLD}`;
// "Sunday, November 22" / "Sunday November 22nd" / "**Sunday**, November 22" /
// "Sunday, **Nov. 22**", optionally running on as a range or list ("Thursday,
// November 19–20", "Wednesday into Thursday, November 18 and 19"). Groups:
// weekday, its closing bold, the separator + first date, the rest of the
// range. Capitalised and case-sensitive: "may" is also a verb.
// LOX, Nov 18 2026: read as a lone date, "Wednesday into Thursday, November
// 18 and 19" lost "November 18" and printed "Wednesday into Thursday and 19".
const WEEKDAY_DATE_RE = new RegExp(
    `\\b(${WEEKDAY_ALT})(\\*\\*)?(,?[ \\t]+${FIRST_DATE})(${DATE_MORE})?`, 'g');
// The day numbers inside a matched date expression, in order (bold removed).
const DATE_TOKEN_RE = new RegExp(`(?:\\b(${MONTH_ALT})\\.?\\s+)?\\b(\\d{1,2})${ORDINAL}(?!\\d)(?:,?\\s+(20\\d{2})\\b)?`, 'g');
// The weekday a range's weekday is joined to, at the END of the text before
// it: "Wednesday into ", "Wednesday night and ", "late **Monday** through
// early **", "Wednesday–". Never global: used with exec on fresh strings.
const WEEKDAY_LINK_RE = new RegExp(
    `\\b(${WEEKDAY_ALT})${BOLD}(?:[ \\t]+(?:night|morning|afternoon|evening))?${BOLD}`
    + `(?:[ \\t]*[–—/-][ \\t]*|,?[ \\t]+(?:and|or|through|thru|to|into|until|till|&)[ \\t]+|,[ \\t]+)`
    + `(?:(?:late|early|mid)[ \\t]+)?${BOLD}$`);
// An AFD looks 7 days out, so +8 leaves a day of slack and keeps real
// calendar coincidences further out (Nov 22 2026 IS a Sunday) outside it.
const DATE_WINDOW = { before: 1, after: 8 }; // days around the LOCAL issuance date

function forecastWindow(office, issuanceTime, zoneOverride) {
    const timeZone = zoneOverride || OFFICE_TIMEZONES[office] || 'America/Los_Angeles';
    const [y, m, d] = localParts(getSafeIssueDate(issuanceTime), timeZone).dateKey.split('-').map(Number);
    const days = [];
    for (let off = -DATE_WINDOW.before; off <= DATE_WINDOW.after; off++) {
        const t = new Date(Date.UTC(y, m - 1, d + off)); // UTC calendar math: rolls Dec -> Jan
        days.push({ year: t.getUTCFullYear(), month: t.getUTCMonth(), day: t.getUTCDate(), weekday: t.getUTCDay() });
    }
    return days;
}

// The dates in a matched expression, in order: [{ month, day, year }]. A day
// without a month takes the previous one's ("November 18 and 19"). Null when
// the days do not run forward: the "3" in "November 19 and 3 more days" is
// not a date (the caller decides whether the run-on was one anyway).
function parseDates(expr) {
    const dates = [];
    for (const m of expr.replace(/\*\*/g, '').matchAll(DATE_TOKEN_RE)) {
        const prev = dates[dates.length - 1];
        const month = m[1] ? MONTH_INDEX[m[1]] : prev?.month;
        if (month === undefined) return null;
        const day = Number(m[2]);
        if (prev && !m[1] && day <= prev.day) return null;
        dates.push({ month, day, year: m[3] ? Number(m[3]) : null });
    }
    return dates.length ? dates : null;
}

// Index of that date in the forecast window, or -1.
const windowIndex = (days, { month, day, year }) =>
    days.findIndex(x => x.month === month && x.day === day && (!year || x.year === year));

// The weekday runs a range may belong to, each ending with `weekday`:
// "Wednesday into Thursday" -> [[3, 4]]; "late **Monday** through early
// **Wednesday**" -> [[1, 3]]. A weekday joined through a comma may belong to
// the clause before ("Showers end Wednesday, and Thursday, November 19-21"),
// so the run up to that comma is a candidate too.
function weekdayRuns(before, weekday) {
    const run = [WEEKDAYS.indexOf(weekday)];
    const runs = [];
    for (let i = 0; i < 6; i++) {
        const m = WEEKDAY_LINK_RE.exec(before);
        if (!m) break;
        if (m[0].includes(',')) runs.push([...run]);
        run.unshift(WEEKDAYS.indexOf(m[1]));
        before = before.slice(0, m.index);
    }
    runs.push(run);
    return runs;
}

// The first date must be inside the window, on the first weekday of the run.
// Later dates must each be a real calendar day after the one before ("November
// 31" is not), and under two or more weekdays the last date must fall on the
// last weekday ("Wednesday into Thursday, November 18 and 19"). Under one
// weekday ("Thursday, November 19-20") only the first date has a weekday to
// match. A single date: inside the window, on its weekday, as before.
function datesFitWeekdays(days, dates, run) {
    const i0 = windowIndex(days, dates[0]);
    if (i0 < 0) return false;
    const { year, month, day } = days[i0];
    let t = Date.UTC(year, month, day);
    const weekdays = [days[i0].weekday];
    for (const d of dates.slice(1)) {
        const y = d.year ?? new Date(t).getUTCFullYear();
        let u = Date.UTC(y, d.month, d.day);
        if (!d.year && u <= t) u = Date.UTC(y + 1, d.month, d.day); // "December 31 through January 1"
        if (u <= t || new Date(u).getUTCDate() !== d.day) return false;
        weekdays.push(new Date(u).getUTCDay());
        t = u;
    }
    const last = weekdays.length - 1;
    if (run.length === 1) return weekdays[0] === run[0];
    if (run.length === weekdays.length) return run.every((w, n) => weekdays[n] === w);
    return weekdays[0] === run[0] && weekdays[last] === run[run.length - 1];
}

const boldCount = (s) => (s.match(/\*\*/g) || []).length;

// A weekday/date expression is kept only if its dates fall on its weekdays
// inside the window; otherwise the whole date expression goes (range and all,
// never leaving "and 19" or "-19" behind) and the weekday wording stays.
function fixWeekdayDates(text, office, issuanceTime, timeZone) {
    let days = null;
    return text.replace(WEEKDAY_DATE_RE, (match, weekday, boldClose, first, more, offset, whole) => {
        days ??= forecastWindow(office, issuanceTime, timeZone);
        const head = weekday + (boldClose || '');
        // Removing the date may take one of a bold pair with it. A closer
        // ("**Sunday, November 22**") is put back after the weekday. An
        // opener whose closer lies past the date ("Sunday, **November 22
        // brings rain**") cannot be: that shape is left as written.
        const drop = (removed, kept = '') => {
            if (boldCount(removed) % 2 === 0) return head + kept;
            const inBold = boldCount(whole.slice(0, offset) + head) % 2 === 1;
            return inBold || removed.endsWith('**') ? head + '**' + kept : match;
        };
        let range = more ? parseDates(first + more) : null;
        // Days that do not run forward ("November 19 and 3 more days") are
        // read as not a range: the number is never removed. Only a dash or
        // slash touching both numbers where the clause ends ("November
        // 19–18.") is a bad range.
        if (more && !range && /^[–/-]/.test(more)
            && CLAUSE_ENDS_RE.test(whole.slice(offset + match.length))) range = [];
        if (range) {
            const runs = weekdayRuns(whole.slice(0, offset), weekday);
            return range.length > 1 && runs.some(run => datesFitWeekdays(days, range, run)) ? match : drop(first + more);
        }
        // A single date, or a run-on that is not a date range: the first date
        // alone is checked against the weekday before it, as it always was.
        const single = parseDates(first);
        if (single && datesFitWeekdays(days, single, [WEEKDAYS.indexOf(weekday)])) return match;
        return drop(first, more || '');
    });
}

// Commentary about the source or the prompt, never forecast content. Specific
// phrases only: "the source of the moisture", "the original forecast", "changes
// to the original discussion" (UPDATE sections) and "Note that winds will be
// strongest..." are real weather prose.
const ASIDE_RES = [
    /\bthe (?:source|original) (?:text|wording)\b/i,
    /\bthe source (?:AFD|product|discussion)\b/i,
    /\bthe (?:source|original) (?:reads|says|states|lists|uses)\b/i,
    /\b(?:appears|seems) to be (?:the|an?) (?:issuance|issue) time\b/i,
    /\bthese instructions\b/i,
    /\b[Aa]s an AI\b/,
];
const isAside = (s) => ASIDE_RES.some(re => re.test(s));

// Sentences only about the document or the calendar (Nov 18 2026, PR #48
// measurement: 11 of 33 sections had one). Each pattern must match a WHOLE
// sentence (bold removed) built only from narration and metadata: a date, a
// clock time, an office. Any forecast word makes it fail, so "This aviation
// forecast, issued Wednesday at 5:28 PM, warns that flying conditions will get
// worse tonight" stays; the prompt has to prevent that kind.
const N_WEEKDAY = '(?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)';
const N_PART = '(?:\\s+(?:morning|afternoon|evening|night))?';
// "Wednesday, November 18, 2026" / "November 18" / "Wednesday evening"
const N_DATE = `(?:(?:${N_WEEKDAY}${N_PART},?\\s+)?(?:${MONTH_ALT})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+20\\d{2})?|${N_WEEKDAY}${N_PART})`;
const N_ZONE = '(?:[A-Z]{1,2}[SD]T|(?:Eastern|Central|Mountain|Pacific|Alaska|Hawaii)(?:\\s+(?:Standard|Daylight))?(?:\\s+[Tt]ime)?)';
const N_TIME = `(?:\\d{1,2}(?::\\d{2})?\\s*(?:AM|PM|a\\.m\\.|p\\.m\\.)(?:\\s+${N_ZONE})?|noon|midnight)`;
// Up to six words ("Los Angeles/Oxnard", "Peachtree City (FFC)"); the cap
// keeps a long run of capitalised words from backtracking quadratically.
const N_PLACE = "[A-Z][\\w.'-]*(?:[ /-][A-Z][\\w.'-]*){0,5}(?:\\s+\\([A-Z]{3,4}\\))?";
// "the National Weather Service office in Houston/Galveston", "the NWS
// office in Peachtree City (FFC)", "the Los Angeles/Oxnard office"
const N_OFFICE = `(?:the\\s+)?(?:(?:National Weather Service|NWS)(?:\\s+(?:forecast\\s+)?office)?(?:\\s+(?:in|at|for)\\s+${N_PLACE})?|${N_PLACE}\\s+(?:forecast\\s+)?office|(?:forecast\\s+)?office(?:\\s+in\\s+${N_PLACE})?)`;
const N_META = `(?:,?\\s+(?:(?:at|on|by|from|in|around)\\s+)?(?:${N_TIME}|${N_DATE}|${N_OFFICE}))`;
const N_DOC = '(?:This|The)\\s+(?:[A-Za-z-]+\\s+){0,3}?(?:forecast|discussion|outlook|update|section|product)(?:\\s+package)?';
// Calendar words only: "the rest of this week and into the weekend".
const N_CAL_WORDS = `(?:,?\\s+(?:through|until|to|into|and|the|rest|of|this|next|coming|week|weekend|days?|ahead|${N_DATE}))+`;
const NARRATION_RES = [
    // "This marine forecast was issued at 12:01 PM on Wednesday, November 18,
    // 2026, by the National Weather Service office in Houston/Galveston."
    // At least one time, date or office: a bare "The forecast has been
    // updated." is how an UPDATE section says what happened, so it stays.
    new RegExp(`^${N_DOC}(?:\\s+from\\s+${N_OFFICE})?,?\\s+(?:was|is|has been)\\s+(?:issued|updated|released|written)${N_META}+\\.$`),
    // "Sunday would fall on November 22 and Monday on November 23, based on
    // the issue date of Wednesday, November 18."
    new RegExp(`^${N_WEEKDAY}\\s+(?:(?:would|will)\\s+(?:fall|be)|falls|is)\\s+on\\s+${N_DATE}`
        + `(?:,?\\s+and\\s+${N_WEEKDAY}(?:\\s+(?:(?:would|will)\\s+(?:fall|be)|falls|is))?\\s+on\\s+${N_DATE})*`
        + `,?\\s+(?:based on|counting from|going by|given)\\s+the\\s+(?:issue|issuance)\\s+(?:date|time)(?:\\s+of\\s+${N_DATE})?\\.$`),
    // "Since today is Wednesday, November 18, the work week runs through
    // Friday, November 20." / "Since this forecast was issued on Wednesday,
    // November 18, that stretch covers the rest of this week and into the
    // weekend."
    new RegExp('^Since\\s+(?:today\\s+is|(?:this|the)\\s+(?:forecast|discussion|update|outlook)\\s+was\\s+issued\\s+on|the\\s+(?:issue|issuance)\\s+date\\s+is)'
        + `\\s+${N_DATE},\\s+(?:the|this|that)\\s+(?:work\\s*week|week|weekend|stretch|period)\\s+(?:runs|lasts|covers|extends|ends|means|includes|refers\\s+to|is)${N_CAL_WORDS}\\.$`),
];
const isNarration = (s) => {
    const t = s.replace(/\*\*/g, '').trim();
    return NARRATION_RES.some(re => re.test(t));
};

// Sentence end: punctuation (+ closing quote/bracket/bold), whitespace, then
// a capital or digit. Decimals ("0.50") and "a.m. tomorrow" never split.
const SENTENCE_END_RE = /([.!?]+["'”’)\]*]*)(\s+)(?=["'“‘(*]*[A-Z0-9])/g;

function stripAsidesFromParagraph(p) {
    const q = p.replace(/[ \t]*\([^()\n]*\)/g, (m) => (isAside(m) ? '' : m));
    const sentences = [];
    let last = 0;
    for (const m of q.matchAll(SENTENCE_END_RE)) {
        const end = m.index + m[1].length;
        sentences.push({ text: q.slice(last, end), sep: m[2] });
        last = end + m[2].length;
    }
    sentences.push({ text: q.slice(last), sep: '' });
    const kept = sentences.filter(s => !isAside(s.text) && !isNarration(s.text));
    if (q === p && kept.length === sentences.length) return p;
    return kept.map(s => s.text + s.sep).join('').replace(/[ \t]{2,}/g, ' ').trim();
}

// Returns `text` itself when nothing is removed (no early exit: the
// narration patterns are whole-sentence, so they cannot pre-test the text).
function stripAsides(text) {
    const pieces = text.split(/(\n[ \t]*\n\s*)/); // odd indices: paragraph breaks
    let changed = false;
    for (let i = 0; i < pieces.length; i += 2) {
        const cleaned = stripAsidesFromParagraph(pieces[i]);
        if (cleaned !== pieces[i]) { pieces[i] = cleaned; changed = true; }
    }
    if (!changed) return text;
    let out = '';
    for (let i = 0; i < pieces.length; i += 2) {
        if (!pieces[i].trim()) continue; // a paragraph the filter emptied
        if (out) out += pieces[i - 1];
        out += pieces[i];
    }
    return out;
}

// `timeZone` (optional) dates the forecast window in an explicit zone rather
// than the office's — the National Desk passes America/New_York. Office
// callers do not pass it and behave as before.
// Its output is stored in the shared cache (translate-issuance, national-lede):
// bump the version in api/_shared-cache.js when this output's rules change.
export function sanitizeTranslation(text, { office, issuanceTime, timeZone } = {}) {
    if (typeof text !== 'string' || !text) return text;
    // A pressure gradient may drive wind, but is never a speed. Reject
    // the mistranslation so the reader gets the original expanded text.
    if (/\b(?:wind(?:s| speed)?|gusts?)\s+(?:(?:of|near|around|about|to|up to|at|between|roughly)\s+)*\d+(?:\.\d+)?(?:\s*(?:-|–|to|and)\s*\d+(?:\.\d+)?)?\s*(?:mb|millibars?|hpa)\b/i.test(text.replace(/\*\*/g, ''))) return '';
    const out = fixWeekdayDates(stripAsides(text), office, issuanceTime, timeZone);
    return out.trim() ? out : text; // never blank a translation
}
