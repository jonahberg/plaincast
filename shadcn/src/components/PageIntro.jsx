import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowRight } from 'lucide-react';

import { OFFICE_COORDS, OFFICE_NAMES, OFFICE_TIMEZONES } from '@data/offices.js';
import { alertLinkName } from '@/lib/alert-status';
import { OFFICES_WITHOUT_NORMAL, moonPhase, sunTimes } from '@/lib/almanac';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { readingOrNull, timeAgo } from '@/lib/format';

// Phone almanac grids (static strings so Tailwind can see them): column
// count, hairlines between columns, a rule above every row after the first.
// sm+ resets the row rules and lays the cells out in one row.
const PHONE_GRID = {
    1: 'grid-cols-1',
    2: 'grid-cols-2 [&>div:nth-child(even)]:border-l [&>div:nth-child(even)]:pl-3 [&>div:nth-child(n+3)]:border-t sm:[&>div:nth-child(n+3)]:border-t-0',
    3: 'grid-cols-3 [&>div:not(:nth-child(3n+1))]:border-l [&>div:not(:nth-child(3n+1))]:pl-3 [&>div:nth-child(n+4)]:border-t sm:[&>div:nth-child(n+4)]:border-t-0',
};
const LAST_SPAN = { 1: '', 2: 'max-sm:col-span-2', 3: 'max-sm:col-span-3' };

function sinceText(iso, tz) {
    if (!iso) return 'the last update';
    try {
        const t = new Date(iso).toLocaleString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz });
        return `the ${t} update`;
    } catch (e) {
        return 'the last update';
    }
}

// The almanac strip: sun + moon computed client-side, live conditions from
// /api/conditions when the deployed functions are reachable. A typeset
// ledger: one hairline-ruled row on desktop, a 3-column grid on phones.
//
// When live conditions are expected (the latest edition, online), their two
// cells are laid out from the first frame, blank while the reading is on its
// way, so its arrival fills a cell instead of regridding the strip and
// pushing everything below it. A reading that settles empty drops its cell
// (an empty cell never shows a dash) and the rest close up; the strip keeps
// its height, since 4 to 6 cells are two rows on phones and one from sm.
// An office with no normal high at all never reserves that cell.
export function Almanac({ office, conditions, conditionsExpected }) {
    const tz = OFFICE_TIMEZONES[office];
    const cells = useMemo(() => {
        const out = [];
        // null/undefined mean "no reading" (+null would render as 0°).
        const temp = readingOrNull(conditions?.temp);
        const normal = readingOrNull(conditions?.normal);
        if (conditionsExpected) {
            // A no-break space holds the cell's line box until it fills.
            const live = (label, value) => {
                if (value !== null) out.push({ label, value: `${value}°` });
                else if (!conditions) out.push({ label, value: '\u00a0' });
            };
            live('Now', temp);
            if (!OFFICES_WITHOUT_NORMAL.has(office)) live('Normal high', normal);
        } else {
            if (temp !== null) {
                out.push({ label: 'Now', value: `${temp}°` });
            }
            if (normal !== null) {
                out.push({ label: 'Normal high', value: `${normal}°` });
            }
        }
        const coords = OFFICE_COORDS[office];
        if (coords) {
            const s = sunTimes(coords[0], coords[1], new Date());
            if (s) {
                const fmt = d => d.toLocaleString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz });
                const mins = Math.round((s.sunset - s.sunrise) / 60000);
                out.push({ label: 'Sunrise', value: fmt(s.sunrise) });
                out.push({ label: 'Sunset', value: fmt(s.sunset) });
                if (mins > 0 && mins < 1440) {
                    out.push({ label: 'Daylight', value: `${Math.floor(mins / 60)}h ${mins % 60}m` });
                }
            }
        }
        const m = moonPhase(new Date());
        out.push({ label: 'Moon', value: m.name });
        return out;
    }, [office, conditions, conditionsExpected, tz]);

    if (!cells.length) return null;
    // Phones: a tidy grid, never a ragged wrap. Six cells (the usual case)
    // are 3×2; four (no live conditions, e.g. an archived edition) are 2×2;
    // an odd remainder stretches the last cell so every row rule spans the
    // full width.
    const n = cells.length;
    const cols = n === 4 ? 2 : Math.min(n, 3);
    const lastSpan = n % cols ? cols - (n % cols) + 1 : 1;
    return (
        <dl
            className={cn(
                'mt-8 grid border-y text-[13px] leading-5 [&>div]:py-2.5 [&>div]:pr-3',
                PHONE_GRID[cols],
                // sm+: one row of content-sized cells, hairlines between them.
                'sm:auto-cols-auto sm:grid-flow-col sm:grid-cols-none sm:[&>div]:pr-4 sm:[&>div:last-child]:pr-0',
                'sm:[&>div:not(:first-child)]:border-l sm:[&>div:not(:first-child)]:pl-4'
            )}
            aria-label="Current conditions and almanac"
        >
            {cells.map(({ label, value }, i) => (
                <div key={label} className={cn('min-w-0', i === n - 1 && LAST_SPAN[lastSpan])}>
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="font-medium tabular-nums sm:whitespace-nowrap">{value}</dd>
                </div>
            ))}
        </dl>
    );
}

// The longest of `variants` that fits the room `boxRef` has on its one
// line, chosen before the frame paints and again whenever the row resizes.
// `measureRef` holds every variant, invisible and out of flow; `textRef` is
// the visible text, so the room is the box minus what sits before the text.
function useFittingVariant(variants, { boxRef, anchorRef, textRef, measureRef }) {
    const [index, setIndex] = useState(0);
    const key = variants.join('\n');
    useLayoutEffect(() => {
        const box = boxRef.current;
        if (!box || !variants.length) return undefined;
        const fit = () => {
            const anchor = anchorRef.current;
            const text = textRef.current;
            const measure = measureRef.current;
            if (!anchor || !text || !measure) return;
            const room = box.clientWidth - (text.getBoundingClientRect().left - anchor.getBoundingClientRect().left);
            const widths = [...measure.children].map(el => el.getBoundingClientRect().width);
            const i = widths.findIndex(w => w <= room + 0.5);
            setIndex(i < 0 ? widths.length - 1 : i);
        };
        fit();
        if (!('ResizeObserver' in window)) return undefined;
        const observer = new ResizeObserver(fit);
        observer.observe(box);
        return () => observer.disconnect();
    }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
    return Math.max(0, Math.min(index, variants.length - 1));
}

// The alert half of the status row. Nothing while the alerts feed is pending
// (or unreadable); a muted "No active alerts" once it settles empty; with
// alerts, one line that links to the Active Alerts section: the count, then
// the most severe event names. The row is one fixed-height line, so the text
// condenses to fit (two names, one name, then the count alone, always with
// an accurate "+N") and never wraps or cuts a word.
function AlertStatus({ row, onJump }) {
    const refs = { boxRef: useRef(null), anchorRef: useRef(null), textRef: useRef(null), measureRef: useRef(null) };
    const live = row?.kind === 'live' && row.summary;
    const variants = live
        ? (row.variants?.length ? row.variants : [row.summary.text])
        : ['Watches and warnings in this discussion', 'Watches and warnings'];
    const linked = Boolean(row) && (row.kind === 'live' || row.kind === 'listed');
    const index = useFittingVariant(linked ? variants : [], refs);
    if (!row || row.kind === 'pending' || row.kind === 'unavailable') return null;
    if (row.kind === 'none') {
        return <span className="min-w-0 truncate">No active alerts</span>;
    }
    const label = live ? row.summary.label : 'Watches and warnings in this discussion. Jump to them.';
    return (
        <span ref={refs.boxRef} className="flex min-w-0 flex-1">
            <a
                ref={refs.anchorRef}
                href="#section-active-alerts"
                aria-label={alertLinkName(variants[index], label)}
                onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                    e.preventDefault();
                    onJump?.();
                }}
                className={cn(
                    'tap-target relative inline-flex min-w-0 items-center gap-1.5 rounded-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50',
                    live && row.severe ? 'text-destructive' : 'text-foreground'
                )}
            >
                <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                <span ref={refs.textRef} className="min-w-0 truncate">{variants[index]}</span>
                {/* Zero-size and clipped, so the longest variant can never
                    widen the page; its children keep their natural widths. */}
                <span aria-hidden="true" className="pointer-events-none invisible absolute top-0 left-0 size-0 overflow-hidden">
                    <span ref={refs.measureRef} className="flex w-max flex-col whitespace-nowrap">
                        {variants.map(v => <span key={v} className="w-max">{v}</span>)}
                    </span>
                </span>
            </a>
        </span>
    );
}

// "Issued Wednesday, November 18 at 1:42 PM PST (1 hour ago)". The clock and
// the relative time each stay whole, so a narrow row wraps between them,
// never inside "(1 hour ago)" or "1:42 PM PST".
function IssuedAt({ at, ago }) {
    // An engine that formats without " at " keeps the date breakable;
    // only the relative time is held together then.
    const cut = at.lastIndexOf(' at ');
    const day = cut > 0 ? at.slice(0, cut + 4) : at;
    const clock = cut > 0 ? at.slice(cut + 4) : '';
    return (
        <span>
            Issued {day}{clock && <span className="whitespace-nowrap">{clock}</span>}
            {ago && <>{' '}<span className="whitespace-nowrap">({ago})</span></>}
        </span>
    );
}

export function PageIntro({
    office, takeawayHTML, takeawayFromMessages, forecaster, issued, brief, lastVisitId,
    changelog, changelogPending = false, editions, currentEditionId, onSelectEdition, viewingHistorical,
    changelogHref, onOpenChangelog, onChangelogIntent, alertRow, onJumpToAlerts,
}) {
    const tz = OFFICE_TIMEZONES[office];
    const takeawayIsList = takeawayHTML.includes('class="takeaway-list"');
    const since = changelog && !viewingHistorical ? changelog : null;
    // The sentence is on its way: hold its place (a few skeleton lines in the
    // callout frame) so it fills in instead of pushing the page down.
    const sinceHeld = !since && changelogPending && !viewingHistorical;

    // The meta line: one wrapping row of sans facts, `·`-separated.
    const meta = [];
    if (issued) meta.push(<IssuedAt key="issued" at={issued.at} ago={issued.ago} />);
    if (forecaster) meta.push(<span key="forecaster">Forecaster: {forecaster}</span>);
    // Second row: the edition picker, then the alert status. In place from
    // the first frame (the boot edition stands in for the list), so neither
    // half's arrival moves the other.
    const picker = editions.length > 0 && (
        // A deep-linked edition older than the NWS retention window isn't
        // in the list — show it as "Archived", never as Latest. Always
        // controlled: '' (no matching item) shows the placeholder instead
        // of flipping to uncontrolled.
        <Select
            value={!currentEditionId || editions.some(e => e.id === currentEditionId)
                ? (currentEditionId || editions[0].id)
                : ''}
            onValueChange={onSelectEdition}
        >
            <SelectTrigger
                size="sm"
                className="tap-target h-auto shrink-0 gap-1 rounded-sm border-none bg-transparent p-0 text-[13px] text-muted-foreground shadow-none hover:text-foreground dark:bg-transparent dark:hover:bg-transparent"
                aria-label="Forecast edition"
            >
                <SelectValue placeholder="Archived edition" />
            </SelectTrigger>
            <SelectContent>
                {editions.map((item, i) => (
                    <SelectItem key={item.id} value={item.id}>
                        {i === 0
                            ? 'Latest edition'
                            : `${item.time.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: tz })} (${timeAgo(item.time)})`}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
    const status = <AlertStatus row={alertRow} onJump={onJumpToAlerts} />;
    const hasStatus = Boolean(alertRow) && !['pending', 'unavailable'].includes(alertRow.kind);

    const links = (
        <p className={cn('flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] leading-5', since || sinceHeld ? 'mt-2' : 'mt-4 pointer-coarse:mt-5')}>
            <a
                href={changelogHref}
                onClick={onOpenChangelog}
                onPointerEnter={onChangelogIntent}
                onPointerDown={onChangelogIntent}
                onFocus={onChangelogIntent}
                className="tap-target font-medium text-brand underline decoration-brand/40 underline-offset-4 hover:decoration-brand"
            >
                {lastVisitId ? 'Changes since your last visit' : 'Forecast history'}
                <ArrowRight className="ml-1 inline size-3.5" aria-hidden="true" />
            </a>
        </p>
    );

    return (
        <section className="pb-2">
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5 font-semibold uppercase tracking-[0.085em] text-muted-foreground">
                <span className="hidden min-[375px]:inline">National Weather Service</span>
                <span className="min-[375px]:hidden">NWS</span>
                {brief?.headline && (
                    <span className="text-foreground"><span aria-hidden="true" className="mr-2 text-muted-foreground">/</span>{OFFICE_NAMES[office]}</span>
                )}
                {viewingHistorical && <Badge variant="outline" className="normal-case tracking-normal">Archived edition</Badge>}
            </p>
            <h1 className="mt-2 font-serif text-[2rem] leading-[1.1] font-semibold tracking-[-0.025em] text-balance sm:text-[2.625rem]">
                {brief?.headline || OFFICE_NAMES[office]}
            </h1>

            {meta.length > 0 && (
                // Row 1. Every item carries its `·` in the 1rem gap to its
                // left; the row is pulled 1rem left inside an overflow-hidden
                // frame, so whichever item starts a line has its separator
                // clipped — no stray dot at a line start, at any width. (The
                // frame's 4px inset keeps focus rings visible.)
                <div className="-mx-1 mt-2 overflow-hidden px-1 py-1">
                    <div className="-ml-4 flex flex-wrap items-center gap-y-1 text-[13px] leading-5 text-muted-foreground">
                        {meta.map(item => (
                            <div key={item.key} className="relative flex items-center pl-4">
                                <span aria-hidden="true" className="absolute left-1.5">·</span>
                                {item}
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* Row 2: one line at a fixed height from the first frame —
                the edition picker, then the alert status (empty while the
                alerts feed is pending). Alerts arriving fill it in place. */}
            <div
                data-slot="status-row"
                className={cn('flex h-7 min-w-0 items-center gap-x-2 text-[13px] leading-5 whitespace-nowrap text-muted-foreground', meta.length > 0 ? 'mt-0.5' : 'mt-5')}
            >
                {picker}
                {picker && hasStatus && <span aria-hidden="true">·</span>}
                {status}
            </div>

            {brief ? (
                <>
                    {brief.summary && <p className="takeaway-lede mt-5">{brief.summary}</p>}
                    {brief.watch && (
                        <div className="mt-5 max-w-[65ch]">
                            <h2 className="text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground">What forecasters are watching</h2>
                            <p className="mt-1.5 font-serif text-[1.125rem] leading-[1.5] text-pretty">{brief.watch}</p>
                        </div>
                    )}
                </>
            ) : takeawayHTML && (
                <div className="mt-5">
                    <p className="text-xs font-medium uppercase tracking-[0.08em] text-muted-foreground">
                        {takeawayFromMessages ? 'Key messages' : 'Key takeaway'}
                    </p>
                    <div
                        className={cn('takeaway-lede mt-2', takeawayIsList && 'is-list')}
                        dangerouslySetInnerHTML={{ __html: takeawayHTML }}
                    />
                </div>
            )}

            {since ? (
                <div className="mt-6 border-l-2 border-brand pl-4">
                    <p className="max-w-[65ch] font-serif text-[1.0625rem] leading-[1.6] text-pretty">
                        <span className="mb-1 block font-sans text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground">Since {sinceText(since.since, tz)}</span>{' '}
                        {since.changelog || 'No material change to the forecast.'}
                    </p>
                    {links}
                </div>
            ) : sinceHeld ? (
                <div className="mt-6 border-l-2 border-brand/40 pl-4">
                    {/* Line boxes of the sentence's own type (17px / 1.6): three
                        on phones, two from sm, the usual length of one. */}
                    <div aria-hidden="true" className="max-w-[65ch] space-y-[0.6em] py-[0.3em] text-[1.0625rem] leading-[1.6]">
                        <Skeleton className="h-[1em] w-full" />
                        <Skeleton className="h-[1em] w-11/12" />
                        <Skeleton className="h-[1em] w-2/3 sm:hidden" />
                    </div>
                    {links}
                </div>
            ) : links}

            <p className="mt-6 text-[13px] leading-5 text-muted-foreground">
                AI summaries by Claude.{' '}
                <a className="tap-target whitespace-nowrap text-brand underline decoration-brand/40 underline-offset-4 hover:decoration-brand" href="/about">How it works</a>
            </p>
        </section>
    );
}
