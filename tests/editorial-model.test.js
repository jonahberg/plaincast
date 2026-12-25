import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { sanitizeTranslation } from '../api/_translation-output.js';
import { buildBoot } from '../api/_boot.js';
import { editorialPrompt, editorialSections, readEditorialResult } from '../api/_editorial.js';
import { briefHash } from '../api/_section-reuse.js';
import { translatableSections } from '../api/_translatable.js';

const office = 'LOX';
const product = JSON.parse(readFileSync(new URL('./fixtures/afd/live-2026-11-11/LOX.json', import.meta.url), 'utf8'));
const { id, issuanceTime, productText } = product;
const narrative = editorialSections(translatableSections(productText));
const task = editorialPrompt(office, issuanceTime, narrative, narrative[0]);
const translation = 'Cooler **Thursday** with rain Thursday night.';
const brief = {
    headline: 'Rain could reach Santa Barbara Thursday night',
    summary: 'Temperatures fall to near normal by Friday. More storms are possible next week.',
    watch: 'Light showers could arrive as early as 10pm Thursday night from Santa Barbara west.',
};
const evidence = [
    'temperatures falling to near normal by Friday',
    'more storms are possible next week',
    'we could see some light showers as early as 10pm Thursday night from Santa Barbara west',
];
const result = (changes = {}) => readEditorialResult(JSON.stringify({
    translation, brief: { ...brief, evidence, ...changes },
}), task.sources, { office, issuanceTime });

describe('editorial model contract', () => {
    it('reads across the public forecast and leaves pilot and marine language out of the lede', () => {
        const { target, sections } = JSON.parse(task.prompt);
        expect(target).toBe('Synopsis');
        expect(sections.map(s => s.section)).toEqual(expect.arrayContaining(['Synopsis', 'Short Term', 'Long Term']));
        expect(sections.some(s => /Aviation|Marine|Alerts/.test(s.section))).toBe(false);
        expect(task.prompt).not.toContain('11/459 PM');
        expect(task.system).toContain('Los Angeles');
        expect(task.system).toContain('name the affected areas');
        expect(task.system).toContain('Preserve uncertainty');
        expect(result()).toEqual({ translation, brief });
        expect(result({ watch: '' }).brief.watch).toBe('');
    });

    it('accepts paragraph citations only when they cover the actual brief', () => {
        const ids = evidence.map(quote => task.sources.findIndex(s => s.replace(/\s+/g, ' ').includes(quote)) + 1);
        expect(result({ evidence: ids })).toEqual({ translation, brief });
        expect(result({ evidence: [0, ...ids] }).brief).toBeNull();
        expect(result({ evidence: [ids[0]] }).brief).toBeNull();
    });

    it('an unsupported number, local quote, unit, hazard or malformed field drops only the brief', () => {
        for (const patch of [
            { evidence: [] }, { evidence: ['Rain will reach downtown Los Angeles'] },
            { watch: 'Up to 300 inches of rain.' }, { watch: 'Expect 10 inches of rain.' },
            { headline: 'Rain for Los Angeles on Thursday' }, { headline: 'Rain moves in on Saturday' },
            { headline: 'Hurricane warning issued' }, { summary: 'a'.repeat(301) },
            { headline: '<script>' }, { summary: '[Link](https://example.com)' },
            { watch: {} }, { summary: null },
        ]) expect(result(patch)).toEqual({ translation, brief: null });
    });

    it('keeps measured ranges together and rejects stitched-together totals', () => {
        const quote = 'Lower elevations could see 3-6 inches of rain and the mountains 6-12 inches.';
        const withRange = summary => readEditorialResult(JSON.stringify({
            translation, brief: { headline: 'Heavy rain possible in the mountains', summary, watch: '', evidence: [quote] },
        }), [quote], { office, issuanceTime }).brief;
        expect(withRange('The mountains could see 6 to 12 inches.')).toBeTruthy();
        expect(withRange('The mountains could see 3–12 inches.')).toBeNull();
    });

    it('keeps plain responses compatible and never renders a broken JSON envelope as weather', () => {
        expect(readEditorialResult(translation, task.sources).translation).toBe(translation);
        expect(readEditorialResult('{"translation":"partial', task.sources).translation).toBeUndefined();
        expect(readEditorialResult('{"translation":5}', task.sources).translation).toBeUndefined();
    });

    it('embeds a validated brief with the exact edition but never model evidence or mismatched data', () => {
        const from = overrides => buildBoot({ office, product, extras: { translation: {
            office, id, complete: true, sections: { Synopsis: translation }, brief: { ...brief, evidence }, ...overrides,
        } } });
        expect(from({}).brief).toEqual(brief);
        expect(from({ id: 'other' }).brief).toBeUndefined();
        expect(from({ office: 'LOT' }).brief).toBeUndefined();
        expect(from({ brief: { ...brief, summary: '</script>' } }).brief).toBeUndefined();
    });

    it('permits reuse only for the same public source, office and local date', () => {
        const hash = briefHash(office, issuanceTime, narrative);
        expect(briefHash(office, '2026-11-12T05:10:00Z', narrative)).toBe(hash);
        expect(briefHash(office, '2026-11-12T08:10:00Z', narrative)).not.toBe(hash);
        expect(briefHash(office, issuanceTime, narrative.slice(0, -1))).not.toBe(hash);
        expect(briefHash('LOT', issuanceTime, narrative)).not.toBe(hash);
    });
});

it('does not publish a pressure gradient as a wind speed', () => {
    expect(sanitizeTranslation('Offshore winds of about **4 to 5 millibars** will develop.')).toBe('');
    const valid = 'A pressure difference of 5 millibars will produce gusts of 25 mph.';
    expect(sanitizeTranslation(valid)).toBe(valid);
});
