import { extractSections } from './_afd-sections.js';
import { sectionDisplayKeys } from '../shadcn/src/lib/afd.js';
import { stripHeaderStamp } from '../docs/js/untranslatable.js';

// Preserve punctuation (0.5 vs 5 inches), short warnings, and removals.
// Match within the same section, so a marine revision cannot be mistaken
// for a change to the land forecast. Keep both sides for the model.
function parts(text) {
    const sections = extractSections(text);
    if (!sections.length) return new Map([['Discussion', [text.trim()]]]);
    const keys = sectionDisplayKeys(sections.map(section => section.key));
    return new Map(sections.map(({ text }, i) => [
        keys[i], stripHeaderStamp(text).split(/\n\s*\n/).map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean),
    ]));
}

export function revisionPassages(prevText, currText) {
    const old = parts(prevText);
    const next = parts(currText);
    const changes = [];
    for (const section of new Set([...next.keys(), ...old.keys()])) {
        const a = old.get(section) || [];
        const b = next.get(section) || [];
        const before = a.filter(p => !b.includes(p));
        const after = b.filter(p => !a.includes(p));
        if (before.length || after.length) changes.push({ section, before, after });
    }
    return changes;
}
