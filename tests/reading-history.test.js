import { describe, it, expect } from 'bun:test';
import { revisionPassages } from '../api/_revision.js';
import { recurringTopics, revisionSummary, storyExcerpts } from '../shadcn/src/lib/history.js';
import { priorEditionId, readMarker, rememberEdition } from '../shadcn/src/lib/visit.js';

const before = '2026-12-25T18:00:00Z';
const after = '2026-12-25T18:06:00Z';
const prev = { id: 'early', time: new Date(before) };
const curr = { id: 'late', time: new Date(after) };

describe('A change needs two editions', () => {
    it('retains tiny, removed and late revisions, including decimals, and drops stamp-only edits', () => {
        const initial = '.SYNOPSIS...25/1000 AM.\nWarming.\n\n.SHORT TERM...\n';
        const old = initial + '0.5 inches.\n\nFlash flooding possible.\n\n.LONG TERM...\nDry.';
        const recent = initial.replace('1000', '1006') + '5 inches.\n\n.LONG TERM...\nFlooding possible.';
        expect(revisionPassages(old, recent)).toEqual([
            { section: 'Short Term', before: ['0.5 inches.', 'Flash flooding possible.'], after: ['5 inches.'] },
            { section: 'Long Term', before: ['Dry.'], after: ['Flooding possible.'] },
        ]);
        expect(revisionPassages(old, old)).toEqual([]);
    });

    it('provides both sides even when an update is beyond the first six paragraphs', () => {
        const paragraphs = Array.from({length: 7}, (_, i) => 'Updated local observation ' + i + '.');
        const changed = revisionPassages('.DISCUSSION...\nMostly dry.', '.DISCUSSION...\n' + [...paragraphs, 'Flooding possible.'].join('\n\n'));
        expect(changed[0].before).toEqual(['Mostly dry.']);
        expect(changed[0].after.at(-1)).toBe('Flooding possible.');
    });

    it('only says nothing changed when the server compared these two editions successfully', () => {
        const entry = { time: curr.time, prevTime: prev.time };
        const quiet = { changelog: null, updated: after, since: before };
        expect(revisionSummary(quiet, entry)?.status).toBe('quiet');
        expect(revisionSummary({ ...quiet, changelog: 'Rain now looks less likely.' }, entry)?.status).toBe('done');
        for (const value of [null, {}, { changelog: null }, { ...quiet, transient: true }, { ...quiet, since: after }, { ...quiet, updated: before }]) {
            expect(revisionSummary(value, entry)).toBeNull();
        }
    });
});

describe('Reading a topic across multiple revisions', () => {
    const first = 'Rainfall may reach 0.25 inches near Mt. Wilson.';
    const next = 'Rainfall may reach 0.75 inches near Mt. Wilson.';
    const wind = 'Winds could subside by Monday.';
    const row = (oldText, newText, key = 'Synopsis') => ({ excerpts: storyExcerpts([{ key, oldText, newText }]) });
    it('preserves amounts and qualifiers, skipping unchanged sentences and aviation', () => {
        const old = row(wind, first + ' ' + wind);
        const newer = row(first + ' ' + wind, next + ' ' + wind);
        expect(old.excerpts.size).toBe(1);
        expect(newer.excerpts.get('Rain & flooding')?.text).toBe(next);
        expect(recurringTopics([newer, old])).toEqual(['Rain & flooding']);
        expect(recurringTopics([old, old])).toEqual([]);
        expect(row(first, next, 'Aviation').excerpts.size).toBe(0);
    });
});

describe('Last visit', () => {
    it('limits the comparison to an older, retained edition, per office', () => {
        const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        const store = new Map();
        try {
            Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
                getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value),
            } });
            rememberEdition('LOX', prev);
            const marker = readMarker('LOX');
            expect(readMarker('LOT')).toBeNull();
            expect(priorEditionId(marker, [curr, prev])).toBe(prev.id);
            expect(priorEditionId(marker, [curr])).toBeNull();
            expect(priorEditionId(marker, [prev])).toBeNull();
            expect(priorEditionId(marker, [curr, { ...prev, time: curr.time }])).toBeNull();
            rememberEdition('LOX', curr);
            rememberEdition('LOX', prev);
            expect(readMarker('LOX')?.id).toBe(curr.id);
            store.set('plaincast-read:LOX', '{');
            expect(readMarker('LOX')).toBeNull();
            Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw Error('unavailable'); } });
            expect(readMarker('LOX')).toBeNull();
            expect(() => rememberEdition('LOX', curr)).not.toThrow();
        } finally {
            if (saved) Object.defineProperty(globalThis, 'localStorage', saved);
            else delete globalThis.localStorage;
        }
    });
});
