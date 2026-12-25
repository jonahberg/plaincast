import { ISSUING_OFFICE_TO_CODE, OFFICE_NAMES, OFFICE_SENDER, OFFICE_STATES, OFFICE_STATIONS } from '../../../docs/js/offices.js';
import { OFFICE_GROUPS } from './offices-groups.js';

// Expand postal abbreviations for search only. The roster's state is the NWS
// alert feed's state, not a claim that the office covers the entire state.
const STATES = {
    AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado',
    CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho',
    IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana',
    ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi',
    MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
    NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma',
    OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota',
    TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington',
    WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico', AS: 'American Samoa', GU: 'Guam',
};

const clean = s => s.toLowerCase().replaceAll('.', '').replace(/[^a-z0-9]+/g, ' ').trim()
    .replace(/\bft /g, 'fort ').replace(/\bsaint /g, 'st ').replace(/\bmt /g, 'mount ');

function indexOffices() {
    return OFFICE_GROUPS.flatMap(({ label, codes }) => codes.map(code => {
        const name = clean(OFFICE_NAMES[code]);
        const state = OFFICE_STATES[code];
        const station = OFFICE_STATIONS[code];
        const airport = clean(station.replace(/^K/, ''));
        const initials = name.split(' ').map(word => word[0]).join('');
        const aliases = [station, airport, OFFICE_SENDER[code]].map(clean);
        if (initials.length > 1) aliases.push(initials);
        const words = [name, code, state, STATES[state], label, ...aliases].filter(Boolean).map(clean).join(' ').split(' ');
        return { code, name, state: state.toLowerCase(), airport, aliases, words };
    }));
}

let index;
export function officeChoices(input, current) {
    if (!input.trim()) {
        const regions = OFFICE_GROUPS.map(({ label, codes }) => ({ label, codes: codes.filter(code => code !== current) }));
        return [{ label: 'Current office', codes: [current] }, ...regions.filter(g => g.codes.length)];
    }
    const q = clean(input).replace(/^(?:nyc|new york city)\b/, 'new york');
    if (!q) return [];
    const terms = q.split(' ');
    const issuing = ISSUING_OFFICE_TO_CODE[q.toUpperCase()];
    index ??= indexOffices();
    const results = [];
    for (const { code, name, state, airport, aliases, words } of index) {
        let score;
        if (code.toLowerCase() === q || issuing === code || name === q) score = 0;
        // Break ties between initials with the station (SF → SFO before Sioux Falls).
        else if (aliases.includes(q)) score = airport.startsWith(q) ? 1 : 2;
        else if (state === q) score = 3;
        else if (name.startsWith(q)) score = 4;
        else if (terms.every(term => words.some(word => word.startsWith(term)))) score = 5;
        else if (q.length >= 3 && name.includes(q)) score = 6;
        else continue;
        results.push({ code, score });
    }
    const codes = results.sort((a, b) => a.score - b.score).map(r => r.code);
    return codes.length ? [{ label: codes.length === 1 ? '1 match' : codes.length + ' matches', codes }] : [];
}
