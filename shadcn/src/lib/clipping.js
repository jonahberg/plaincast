// A clipping is a snapshot of exactly what the reader opened. Rendering it
// locally avoids another forecast/model request or a race with a new edition.
import { formatInZone } from './format.js';
import { buildOfficeUrl, parseRoute } from './route.js';
import { SITE_ORIGIN } from './seo.js';

export function clippingData({ office, city, timeZone, shareUrl, issuedAt, brief }) {
    // Never export tracking parameters, preview hostnames or URL fragments.
    const { edition, view } = parseRoute(shareUrl);
    const url = buildOfficeUrl(SITE_ORIGIN, office, { edition, view }).href;
    const link = { city, url, title: view ? city + ' forecast history' : city + ' forecast' };
    if (view || !edition || !issuedAt || !Number.isFinite(Date.parse(issuedAt)) || !brief) return link;

    const headline = brief.headline?.trim() || '';
    const summary = brief.summary?.trim() || '';
    if (!summary && !headline) return link;
    const stamp = formatInZone(new Date(issuedAt), {
        timeZone, year: 'numeric', month: 'short', day: 'numeric',
        hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    });
    return {
        ...link, stamp, headline, summary, watch: brief.watch?.trim() || '',
        filename: 'Plaincast-' + office + '-' + new Date(issuedAt).toISOString().slice(0, 16).replace(':', '') + 'Z.png',
    };
}

// Measure rather than truncating at a character count. Never cut off a
// qualifier, a range, or the end of a sentence to make it fit a template.
export function wrapText(text, fits) {
    const lines = [];
    let current = '';
    for (const word of text.trim().split(/\s+/)) {
        const next = current ? current + ' ' + word : word;
        if (current && !fits(next)) {
            lines.push(current);
            current = word;
        } else {
            current = next;
        }
    }
    if (current) lines.push(current);
    return lines;
}

const WIDTH = 1080;
const PAD = 70;
const MEASURE = WIDTH - 2 * PAD;
const SERIF = '"Source Serif 4", Georgia, serif';
const SANS = 'system-ui, sans-serif';
const INK = '#142f40';
const TEAL = '#096d68';
const MUTED = '#506675';

export async function renderClipping(canvas, data) {
    // Offline/blocked fonts: measure AND draw with the same fallback.
    if (document.fonts) {
        await Promise.allSettled([400, 600].map(weight => document.fonts.load(weight + ' 44px "Source Serif 4"')));
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    const rows = [];
    let y = 0;
    const line = (text, font, { x = PAD, color = INK, width = MEASURE, align = 'left' } = {}) =>
        rows.push({ text, font, x, y, color, width, align });
    const rule = (height, color) => rows.push({ height, color, y });
    const paragraph = (text, font, leading, color = INK) => {
        ctx.font = font;
        const lines = wrapText(text, t => ctx.measureText(t).width <= MEASURE);
        for (const s of lines) {
            y += leading;
            line(s, font, { color });
        }
    };

    // Reuse the decoded local mark. Keep the export fully functional if
    // the icon failed to load or the reader is offline on an older cache.
    const mark = document.querySelector?.('.nameplate img');
    const showMark = mark?.complete && mark.naturalWidth > 0;
    y = 104;
    line('Plaincast', '700 68px ' + SERIF, { x: PAD + (showMark ? 86 : 0) });
    line(data.stamp, '500 29px ' + SANS, { x: WIDTH - PAD, width: 582, align: 'right', color: MUTED });
    y += 32;
    rule(3, TEAL);
    y += 68;
    line(data.city, '650 36px ' + SANS, { color: TEAL });
    if (data.headline) {
        y += 8;
        paragraph(data.headline, '600 72px ' + SERIF, 80);
    }
    if (data.summary && data.summary !== data.headline) {
        y += 20;
        paragraph(data.summary, '400 44px ' + SERIF, 59);
    }
    if (data.watch && data.watch !== data.summary) {
        y += 55;
        rule(2, '#d4d4d4');
        y += 59;
        line('What forecasters are watching', '650 32px ' + SANS, { color: TEAL });
        paragraph(data.watch, '400 40px ' + SERIF, 54);
    }
    y += 63;
    rule(2, INK);
    y += 56;
    line('Based on the National Weather Service discussion', '500 29px ' + SANS, { color: MUTED });
    y += 47;
    line(data.url.replace(/^https:\/\//, ''), '500 29px ' + SANS, { color: TEAL });

    canvas.width = WIDTH;
    canvas.height = y + 58;
    ctx.fillStyle = '#fbfcfa';
    ctx.fillRect(0, 0, WIDTH, canvas.height);
    if (showMark) ctx.drawImage(mark, PAD, 41, 76, 76);
    for (const row of rows) {
        ctx.fillStyle = row.color;
        if (row.height) {
            ctx.fillRect(PAD, row.y, MEASURE, row.height);
        } else {
            ctx.font = row.font;
            ctx.textAlign = row.align;
            ctx.fillText(row.text, row.x, row.y, row.width);
        }
    }
    return new Promise((resolve, reject) => canvas.toBlob(blob => {
        if (blob) resolve(blob);
        else reject(new Error('PNG unavailable'));
    }, 'image/png'));
}
