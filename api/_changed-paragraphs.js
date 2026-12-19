// Shared by the office page, RSS feed and AI changelog. Keep this independent of the model SDK.
function paragraphs(text) {
    return String(text || '')
        .split(/\n\s*\n+/)
        .map(p => p.replace(/\s+/g, ' ').trim())
        .filter(Boolean);
}

function normPara(p) {
    return p.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
}

// Paragraphs present in the current AFD but not the previous one (added or
// reworded), skipping short lines, headers, signatures and "None." noise.
export function changedParagraphs(prevText, currText) {
    const prevSet = new Set(paragraphs(prevText).map(normPara));
    return paragraphs(currText).filter(p => {
        if (/^\$\$|^&&/.test(p)) return false;
        const n = normPara(p);
        if (n.length < 60) return false; // headers, short lines, "none", TAF stubs
        return !prevSet.has(n);
    });
}
