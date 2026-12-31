import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowRight, Binoculars, History } from 'lucide-react';

import { OFFICE_COORDS, OFFICE_NAMES, OFFICE_TIMEZONES } from '@data/offices.js';
import { alertLinkName } from '@/lib/alert-status';
import { OFFICES_WITHOUT_NORMAL, moonPhase } from '@/lib/almanac';
import { daylightAt } from '@/lib/daylight';
import { Horizon } from '@/components/Horizon';
import { track, visibleReading } from '@/lib/track';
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

function sinceText(iso, tz) {
    if (!iso) return 'the last update';
    try {
        const t = new Date(iso).toLocaleString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz });
        return `the ${t} update`;
    } catch (e) {
        return 'the last update';
    }
}

// Update the daylight clock independently of the forecast. The decorative
// landscape stays beside the story, even when the conditions feed is down.
function Almanac({ office, conditions, conditionsExpected }) {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const tick = () => { if (!document.hidden) setNow(new Date()); };
        const timer = setInterval(tick, 60000);
        document.addEventListener('visibilitychange', tick);
        return () => {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', tick);
        };
    }, []);
    const tz = OFFICE_TIMEZONES[office];
    const day = useMemo(() => daylightAt(OFFICE_COORDS[office], tz, now), [office, tz, now]);
    const moon = moonPhase(now);
    const solar = [];
    if (day) {
        const fmt = d => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz });
        solar.push({ label: 'Sunrise', value: fmt(day.sunrise) },
            { label: 'Daylight', value: Math.floor(day.minutes / 60) + 'h ' + day.minutes % 60 + 'm' },
            { label: 'Sunset', value: fmt(day.sunset) });
    }
    const out = [];
    if (conditionsExpected) {
        const live = (label, value) => {
            if (value !== null) out.push({ label, value: value + '°F' });
            else if (!conditions) out.push({ label, value: '\u00a0' });
        };
        const normal = readingOrNull(conditions?.normal);
        live(conditions?.station ? 'At ' + conditions.station : 'Now', readingOrNull(conditions?.temp));
        if (!OFFICES_WITHOUT_NORMAL.has(office)) live('Normal high', normal);
    }
    out.push({ label: 'Moon', value: moon.name });
    return (
        <aside aria-label="Current conditions and almanac" className="local-sky">
            <Horizon day={day} phase={moon.phase} />
            <div className="almanac">
                <span className="sr-only">Today in {OFFICE_NAMES[office]}</span>
                {[solar, out].map((row, i) => row.length > 0 && (
                    <dl key={i}>
                        {row.map(cell => (
                            <div key={cell.label}>
                                <dt>{cell.label}</dt>
                                <dd>{cell.value}</dd>
                            </div>
                        ))}
                    </dl>
                ))}
            </div>
        </aside>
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
        : ['Watches and warnings in this discussion', 'Watches and warnings', 'NWS notices'];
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
                    live && row.severe ? 'text-destructive' : live ? 'text-[var(--advisory)]' : 'text-foreground'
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

export function PageIntro({
    office, takeawayHTML, takeawayFromMessages, forecaster, issued, brief, lastVisitId, conditions, conditionsExpected,
    changelog, changelogPending = false, editions, currentEditionId, onSelectEdition, viewingHistorical,
    changelogHref, onOpenChangelog, onChangelogIntent, alertRow, onJumpToAlerts,
}) {
    const summary = useRef(null);
    useEffect(() => {
        if (!summary.current || !brief?.summary) return;
        return visibleReading(document, () => {
            track('forecast-brief', { office, source: brief.generated ? 'ai' : 'extract' });
        }, summary.current, 3000);
    }, [office, brief?.summary, brief?.generated]);

    const tz = OFFICE_TIMEZONES[office];
    const takeawayIsList = takeawayHTML.includes('class="takeaway-list"');
    const since = changelog && !viewingHistorical ? changelog : null;
    // The sentence is on its way: hold its place (a few skeleton lines in the
    // callout frame) so it fills in instead of pushing the page down.
    const sinceHeld = !since && changelogPending && !viewingHistorical;

    // The edition picker and the alert status share one line. In place from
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
                className="tap-target h-auto shrink-0 gap-1 rounded-sm border-none bg-transparent p-0 text-[14px] font-medium text-brand shadow-none hover:text-foreground dark:bg-transparent dark:hover:bg-transparent"
                aria-label="Forecast edition"
            >
                <SelectValue placeholder="Editions">Editions</SelectValue>
            </SelectTrigger>
            <SelectContent>
                {editions.map((item, i) => (
                    <SelectItem key={item.id} value={item.id}>
                        {i === 0
                            ? (viewingHistorical ? 'Latest edition' : 'This edition')
                            : `${item.time.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: tz })} (${timeAgo(item.time)})`}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
    const status = <AlertStatus row={alertRow} onJump={onJumpToAlerts} />;
    const hasStatus = Boolean(alertRow) && !['pending', 'unavailable'].includes(alertRow.kind);

    const links = (
        <p className={cn('flex flex-wrap items-center gap-x-4 gap-y-1 text-[14px] leading-5', since || sinceHeld ? 'mt-2' : 'mt-4 pointer-coarse:mt-5')}>
            <a
                href={changelogHref}
                onClick={onOpenChangelog}
                onPointerEnter={onChangelogIntent}
                onPointerDown={onChangelogIntent}
                onFocus={onChangelogIntent}
                className="tap-target font-medium text-brand underline-offset-4 hover:underline"
            >
                {lastVisitId ? 'Changes since your last visit' : 'Forecast history'}
                <ArrowRight className="ml-1 inline size-3.5" aria-hidden="true" />
            </a>
        </p>
    );

    return (
        <section className={cn('outlook', viewingHistorical && 'archive')}>
            <div className="dateline">
                <span className="city">{brief?.headline ? OFFICE_NAMES[office] : 'Local forecast'}</span>
                {viewingHistorical && <Badge variant="outline">Archived edition</Badge>}
                {issued && (
                    <span title={issued.ago}>
                        <span className="sr-only">Issued </span>
                        <time dateTime={issued.iso}>
                            <span className="hidden sm:inline">{issued.at}</span>
                            <span className="sm:hidden">{issued.short}</span>
                        </time>
                    </span>
                )}
            </div>
            <div className="lead">
                <h1>
                    {brief?.headline || OFFICE_NAMES[office]}
                    <span className="sr-only">
                        {brief?.headline ? ` — ${OFFICE_NAMES[office]}` : ''} NWS forecast ({office})
                    </span>
                </h1>
                <div
                    data-slot="status-row"
                    className={cn('flex h-7 min-w-0 items-center gap-x-3 text-[13px] whitespace-nowrap text-muted-foreground', 'my-4 max-[359px]:gap-x-2')}
                >
                    {picker}
                    {picker && hasStatus && <span aria-hidden="true" className="h-4 border-l" />}
                    {status}
                </div>
                {brief ? (
                    brief.summary && <p ref={summary} className="takeaway-lede">{brief.summary}</p>
                ) : takeawayHTML && (
                    <div>
                        <p className="mb-2 text-sm font-medium text-muted-foreground">
                            {takeawayFromMessages ? 'Key messages' : 'Key takeaway'}
                        </p>
                        <div className={cn('takeaway-lede', takeawayIsList && 'is-list')}
                            dangerouslySetInnerHTML={{ __html: takeawayHTML }} />
                    </div>
                )}
            </div>
            {!viewingHistorical && <Almanac office={office} conditions={conditions} conditionsExpected={conditionsExpected} />}
            <div className="forecast-notes">
                {brief?.watch && (
                    <div>
                        <h2><Binoculars aria-hidden="true" />What forecasters are watching</h2>
                        <p className="note-copy">{brief.watch}</p>
                    </div>
                )}
                {since ? (
                    <div>
                        <h2><History aria-hidden="true" />Since {sinceText(since.since, tz)}</h2>
                        <p className="note-copy">{since.changelog || 'No material change to the forecast.'}</p>
                        {links}
                    </div>
                ) : sinceHeld ? (
                    <div>
                        <div aria-hidden="true" className="space-y-3">
                            <Skeleton className="h-4 w-40 max-w-full" />
                            <Skeleton className="h-4 w-full" />
                            <Skeleton className="h-4 w-3/4" />
                        </div>
                        {links}
                    </div>
                ) : null}
            </div>
            <div className="credits">
                <p>
                    National Weather Service{forecaster ? ' (' + forecaster + ')' : ''}. AI summaries by Claude.{' '}
                    <a className="tap-target whitespace-nowrap text-brand underline-offset-4 hover:underline" href="/about">How it works</a>
                </p>
                {!since && !sinceHeld && links}
            </div>
        </section>
    );
}
