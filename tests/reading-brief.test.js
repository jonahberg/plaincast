import { describe, test, expect } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { fallbackBrief } from '../shadcn/src/lib/brief.js';
import { parseSections } from '../shadcn/src/lib/afd.js';
import { parseBoot } from '../shadcn/src/lib/boot.js';
import { verifiedChange } from '../shadcn/src/lib/nws.js';

const briefOf = text => fallbackBrief(parseSections(text).sections, 'America/Los_Angeles');
const read = b => [b.headline, b.summary, b.watch].join(' ');

// Abridged cases adapted from NWS discussions. The IEM archive keys are
// yyyyMMddHHmm UTC and the AWIPS ID at mesonet.agron.iastate.edu/wx/afos/p.php.
describe('the non-model forecast brief', () => {
    test('LOX 202612251806 — a second hazard late in the synopsis must survive', () => {
        const b = briefOf(`.SYNOPSIS...
A warming trend continues through the weekend. Hazardous beach conditions and coastal flooding are expected as well. The Central Coast will see showers tonight. Showers spread south on Monday. A stronger storm could bring heavy rain and significant flooding later next week.
&&
.LONG TERM...
Rainfall totals remain uncertain until the track is clearer.
&&
.AVIATION...
High confidence in the forecast for KLAX.`);
        expect(b.headline).toMatch(/could bring heavy rain and significant flooding/);
        expect(b.summary).toContain('coastal flooding');
        expect(b.watch).toContain('uncertain');
        expect(read(b)).not.toContain('High confidence');
    });
    test('a long lead keeps the conditional impact and preliminary amounts in context', () => {
        const b = briefOf(`.SYNOPSIS...
Warm weather continues. A stronger storm is expected across Southern California on Wednesday, possibly with heavy rain and significant flooding on the coast.
.LONG TERM...
The current rainfall forecast calls for 3-6 inches at lower elevations. This preliminary forecast could still change.`);
        expect(b.headline).toContain('Wednesday');
        expect(b.summary).toContain('Possible impacts include heavy rain');
        expect(b.watch).toContain('3-6 inches');
        expect(b.watch).toContain('could still change');
    });
    test('preserves a short final warning and recognizes an actual signature', () => {
        for (const phrase of ['Flooding possible.', 'Heavy Snow', 'Hail likely.']) {
            const { sections, forecaster } = parseSections('.DISCUSSION...\nRain continues.\n\n' + phrase + '\n&&');
            expect(forecaster).toBe('');
            expect(sections[0].text).toContain(phrase);
        }
        expect(parseSections('.DISCUSSION...\nRain continues.\n\nSmith\n&&').forecaster).toBe('Smith');
    });
    test('a quiet Los Angeles morning has no artificial suspense', () => {
        const b = briefOf('.SYNOPSIS...\nSunny and dry in Los Angeles today. Temperatures stay near normal. No storms are expected.\n.AVIATION...\nLow confidence in fog timing at KLAX.');
        expect(b.headline).toContain('Sunny');
        expect(b.watch).toBe('');
    });
    const cases = [
        ['AFDLOT 202212230504', 'Widespread snow has eased. Another 4-6 inches of lake effect snow may fall Friday. Blowing snow could cut visibility in open areas.', /4–6.*may fall Friday/],
        ['AFDPSR 202607282300', 'High pressure will build over Arizona. Extreme heat warnings have expanded across the region late this week.', /Extreme heat warnings/],
        ['AFDTAE 202612221507', 'Severe storms are expected Wednesday. Damaging winds and tornadoes are the main threats.', /Damaging winds and tornadoes/],
        ['AFDILM 202410102112', 'Hurricane Milton heads out to sea as cooler, dry air moves in from the north.', /out to sea/],
        ['Regional exceptions', 'Heavy rain continues over the Central Coast. Los Angeles and Ventura counties stay dry.', /Los Angeles and Ventura counties stay dry/],
        ['Distant hazard', 'Skies clear this afternoon. A warm weekend follows. Winds ease tonight. No flash flooding is expected.', /^Skies clear/],
    ];
    for (const [name, text, mustKeep] of cases) test(name, () => {
        const b = briefOf('.SYNOPSIS...\n' + text);
        expect(read(b)).toMatch(mustKeep);
        expect(read(b)).not.toMatch(/<[^>]+>|Confidence:/);
    });

    test('replay every archived discussion with no model, no invented numbers and no boilerplate', () => {
        const fixtures = new URL('./fixtures/afd/', import.meta.url);
        let count = 0;
        for (const day of readdirSync(fixtures).filter(f => f.startsWith('live-'))) {
            for (const file of readdirSync(new URL(day + '/', fixtures)).filter(f => f.endsWith('.json'))) {
                const { productText } = JSON.parse(readFileSync(new URL(day + '/' + file, fixtures)));
                const result = briefOf(productText);
                expect(result.headline.length).toBeGreaterThan(8);
                const copy = read(result);
                expect(copy.length).toBeGreaterThan(12);
                expect(copy).not.toMatch(/https?:|&&|\$\$|^Issued at|^Updated at|<strong>|decameter/i);
                for (const n of copy.match(/\d+/g) || []) expect(productText).toContain(n);
                count++;
            }
        }
        expect(count).toBeGreaterThanOrEqual(20);
    });
});

test('quiet is a verified comparison, never a missing or failed response', () => {
    const pair = { since: '2026-12-25T18:00Z', updated: '2026-12-25T18:06Z', changelog: null };
    expect(verifiedChange(pair)).toEqual(pair);
    expect(verifiedChange({ ...pair, transient: true })).toBeNull();
    expect(verifiedChange({ ...pair, since: null })).toBeNull();
    expect(verifiedChange({ ...pair, since: pair.updated })).toBeNull();
});

test('boot carries the brief as text, excluding unrelated fields', () => {
    const brief = { headline: 'Rain overnight', summary: 'Dry by noon.', watch: '' };
    const data = { v: 1, office: 'LOX', product: { id: 'one', productText: 'Weather' } };
    const from = patch => parseBoot(JSON.stringify({ ...data, brief: { ...brief, ...patch } })).brief;
    expect(from({ evidence: ['raw'] })).toEqual(brief);
    expect(from({ watch: 3 })).toBeUndefined();
    expect(from({ headline: '<script>' })).toBeUndefined();
});

test('a long Chicago message preserves mixed precipitation, timing and uncertainty', () => {
    const b = briefOf(`.KEY MESSAGES...
- Rain may begin Saturday afternoon in some areas, possibly mixing with then changing to snow Saturday night, before ending early Sunday. The snow amount remains uncertain.
- Otherwise dry.
.DISCUSSION...
The uncertainty in placement necessitates probabilities smeared over a large area.`);
    expect(b.headline).toBe('Rain could turn to snow Saturday night');
    expect(b.summary).toContain('in some areas');
    expect(b.watch).toBe('The snow amount remains uncertain.');
    const no = briefOf('.SYNOPSIS...\nThe latest forecast suggests rain is not changing to snow Saturday night, despite earlier weather reports in parts of Illinois.');
    expect(no.headline).not.toContain('could turn');
});

test('a second, later storm stays separate from the near-term forecast', () => {
    const b = briefOf(`.SYNOPSIS...
Temperatures rise this weekend. Coastal flooding is possible. A much stronger storm is expected later next week through New Years Day, possibly with periods of heavy rain and significant flooding issues.`);
    expect(b.headline).toContain('New Year’s Day');
    expect(b.summary).toContain('this weekend');
    expect(b.summary).toContain('Next week’s storm could bring');
});
