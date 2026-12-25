import { useCallback, useEffect, useRef, useState } from 'react';
import { ListFilter, Loader2 } from 'lucide-react';

import { OFFICE_NAMES, OFFICE_TIMEZONES } from '@data/offices.js';
import { computeDiff, renderDiffHTML } from '@data/diff.js';
import { buildTimelineEntries } from '@data/timeline.js';
import { parseSections, translateToPlainEnglish } from '@/lib/afd';
import { fetchAFDList, fetchChangelog, fetchProduct, historyItems } from '@/lib/nws';
import { formatInZone } from '@/lib/format';
import { recurringTopics, revisionSummary, storyExcerpts } from '@/lib/history';
import { priorEditionId, readMarker } from '@/lib/visit';
import {
    Select, SelectContent, SelectGroup, SelectItem, SelectLabel,
    SelectSeparator, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { track } from '@/lib/track';
import {
    Accordion,
    AccordionContent,
    AccordionItem,
    AccordionTrigger,
} from '@/components/ui/accordion';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ChangelogSkeleton } from '@/components/ChangelogFrame';

// ─── The edition ledger (?view=changelog) ───────────────────────────
// All editions are available. The reader can narrow to new editions
// or follow one theme through excerpts from revised passages. The latter
// uses the products already in memory, without another round of AI requests.
//
// Loaded on demand (App.jsx): this module is a chunk fetched only for the
// ledger. App renders the frame around it (back link, title, standfirst —
// ChangelogFrame.jsx) and the same loading skeleton while the chunk
// arrives, so the frame stays put and the skeleton never changes shape.

const BATCH = 8;      // pairs per page (BATCH + 1 product fetches)
const LOOKBACK = 40;  // list metadata to page through (~1 week)

// POSITIONAL results — a failed fetch stays null so pagination indices never
// drift (buildTimelineEntries pairs across the gap).
async function fetchProducts(items) {
    return Promise.all(items.map(async (item) => {
        try {
            const prod = await fetchProduct(item.url);
            if (!prod?.productText || !parseSections(prod.productText).sections.length) return null;
            return { id: item.id, time: item.time, text: prod.productText };
        } catch (e) { return null; }
    }));
}

function timeline(products) {
    return buildTimelineEntries(products, { parseSections, computeDiff })
        .map(entry => ({ ...entry, excerpts: storyExcerpts(entry.changed) }));
}

function dateline(time, tz) {
    return formatInZone(time, {
        weekday: 'short', month: 'short', day: 'numeric',
        hour: 'numeric', minute: '2-digit', timeZone: tz, timeZoneName: 'short',
    });
}

// Per-entry AI summary from /api/changelog?id=, fetched when the entry nears
// the viewport. When a summary is unavailable, show a labeled excerpt
// from the published revision. The full source diff stays available.
function Excerpt({ excerpt, tz, time }) {
    return (
        <div className="text-pretty"
            dangerouslySetInnerHTML={{ __html: translateToPlainEnglish(excerpt.text, tz, time) }} />
    );
}

function EntrySummary({ office, entry, tz }) {
    const { id } = entry;
    const fallback = entry.excerpts.values().next().value;
    const ref = useRef(null);
    const [state, setState] = useState({ status: 'idle', text: '' });

    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        let cancelled = false;
        const run = async () => {
            setState({ status: 'loading', text: '' });
            try {
                const data = await fetchChangelog(office, id);
                if (cancelled) return;
                setState(revisionSummary(data, entry) || { status: 'failed' });
            } catch (e) {
                if (!cancelled) setState({ status: 'failed', text: '' });
            }
        };
        if (!('IntersectionObserver' in window)) { run(); return () => { cancelled = true; }; }
        const io = new IntersectionObserver((ents) => {
            if (!ents.some(e => e.isIntersecting)) return;
            io.disconnect();
            run();
        }, { rootMargin: '300px' });
        io.observe(el);
        return () => { cancelled = true; io.disconnect(); };
    }, [office, id, entry]);

    return (
        <div ref={ref}>
            {(state.status === 'idle' || state.status === 'loading') && (
                <p className="inline-flex items-center gap-2 font-sans text-[13px] text-muted-foreground">
                    <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden="true" /> Summarizing…
                </p>
            )}
            {state.status === 'failed' && (
                fallback ? (
                    <>
                        <p className="mb-1 font-sans text-[13px] text-muted-foreground">NWS excerpt · {fallback.key}</p>
                        <Excerpt excerpt={fallback} tz={tz} time={entry.time} />
                    </>
                ) : <p className="font-sans text-sm text-muted-foreground">Revised sections include {entry.changedKeys.join(', ')}.</p>
            )}
            {state.status === 'done' && <p className="text-pretty">{state.text}</p>}
            {state.status === 'quiet' && <p className="text-muted-foreground">{state.text}</p>}
        </div>
    );
}

function Entry({ entry, office, tz, isLatest, onOpenEdition, excerpt }) {
    const href = isLatest ? `/o/${office}/` : `/o/${office}/?edition=${encodeURIComponent(entry.id)}`;
    const day = formatInZone(entry.time, { weekday: 'short', month: 'short', day: 'numeric', timeZone: tz });
    const clock = formatInZone(entry.time, { hour: 'numeric', minute: '2-digit', timeZone: tz, timeZoneName: 'short' });
    const label = dateline(entry.time, tz);
    return (
        <li className="relative before:absolute before:top-9 before:left-1 before:h-full before:w-px before:bg-border last:before:hidden md:before:top-11">
            <article className="ml-5 grid min-w-0 gap-2 border-b py-6 sm:ml-7 md:grid-cols-[12rem_minmax(0,1fr)] md:gap-8 md:py-8">
                <h2 className="flex flex-wrap items-baseline gap-x-3 text-sm leading-6 md:block">
                    <span aria-hidden="true" className={`absolute top-8 left-0 size-[9px] rounded-full border-2 ring-[5px] ring-background md:top-10 ${isLatest ? 'border-brand bg-brand' : 'border-muted-foreground bg-background'}`} />
                    <time dateTime={entry.time.toISOString()} className="flex flex-wrap items-baseline gap-x-2 tabular-nums md:block">
                        <span className="font-semibold md:block md:text-base">{day}</span>{' '}
                        <span className="text-muted-foreground">{clock}</span>
                    </time>
                    {isLatest && <span className="font-semibold text-brand md:mt-1 md:block">Latest</span>}
                </h2>
                <div className="min-w-0 [overflow-wrap:anywhere]">
                    <div className="max-w-[65ch] font-serif text-[1.0625rem] leading-[1.55] sm:text-[1.1875rem]">
                        {excerpt ? (
                            <Excerpt excerpt={excerpt} tz={tz} time={entry.time} />
                        ) : entry.changedKeys.length ? (
                            <EntrySummary office={office} entry={entry} tz={tz} />
                        ) : (
                            <p className="text-muted-foreground">The discussion is unchanged.</p>
                        )}
                    </div>
                    <Accordion type="single" collapsible className="mt-2">
                        <AccordionItem value="diff">
                            <div className="flex flex-wrap items-center gap-x-5 sm:gap-x-7">
                                <a
                                    href={href}
                                    aria-label={`Read this edition, ${label}`}
                                    onClick={(e) => {
                                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                                        e.preventDefault();
                                        onOpenEdition(isLatest ? null : entry.id);
                                        window.scrollTo({ top: 0 });
                                    }}
                                    className="inline-flex min-h-8 items-center text-sm font-medium text-brand underline decoration-brand/40 underline-offset-4 hover:decoration-brand pointer-coarse:min-h-11"
                                >
                                    Read this edition
                                </a>
                                {entry.changed.length > 0 && (
                                    <AccordionTrigger aria-label={`Compare text, ${label}`} className="min-h-8 items-center gap-1 py-1 text-muted-foreground hover:text-foreground pointer-coarse:min-h-11 [&>svg]:translate-y-0">
                                        Compare text
                                    </AccordionTrigger>
                                )}
                            </div>
                            {entry.changed.length > 0 && (
                                <AccordionContent className="min-w-0 pb-0">
                                    <p className="mt-3 border-t pt-4 text-[13px] leading-5 text-muted-foreground">
                                        Compared with {dateline(entry.prevTime, tz)}.
                                        {entry.forecaster && <> Forecaster {entry.forecaster}.</>}
                                    </p>
                                    <div className="space-y-5 pt-4">
                                        {entry.changed.map(d => (
                                            <div key={d.key}>
                                                <h3 className="mb-2 text-sm font-semibold">{d.key}</h3>
                                                <div
                                                    className="diff-prose font-mono text-[13px] leading-6"
                                                    dangerouslySetInnerHTML={{ __html: renderDiffHTML(d) }}
                                                />
                                            </div>
                                        ))}
                                    </div>
                                </AccordionContent>
                            )}
                        </AccordionItem>
                    </Accordion>
                </div>
            </article>
        </li>
    );
}

export function ChangelogView({ office, onOpenEdition, announce, lastVisitId }) {
    const tz = OFFICE_TIMEZONES[office] || 'America/Los_Angeles';
    const name = OFFICE_NAMES[office] || office;
    const [state, setState] = useState({ status: 'loading' });
    const [filter, setFilter] = useState(null);
    const [attempt, setAttempt] = useState(0);
    // Pagination bookkeeping outside render state (mutated by loadMore).
    const data = useRef({ items: [], products: [] });
    // Bumped by every (re)load: an "Earlier editions" fetch still in flight
    // when the office changes must drop its results, not concat them onto
    // the next office's loading state (that threw and blanked the app).
    const generation = useRef(0);

    useEffect(() => {
        let cancelled = false;
        generation.current++;
        setFilter(null);
        data.current = { items: [], products: [] };
        setState({ status: 'loading' });
        (async () => {
            try {
                const graph = await fetchAFDList(office);
                const items = historyItems(graph, LOOKBACK).filter(item => item.id && Number.isFinite(item.time.getTime()));
                if (cancelled) return;
                // A direct history link may have no App reading state yet.
                const prior = lastVisitId || priorEditionId(readMarker(office), items);
                const boundary = items.findIndex(item => item.id === prior);
                // Cover the forecast page's ten-edition picker in one trip.
                // An older direct visit can be reached by paging back.
                const count = Math.max(BATCH + 1, Math.min(boundary + 1, 10));
                const products = await fetchProducts(items.slice(0, count));
                if (cancelled) return;
                data.current = { items, products };
                const entries = timeline(products);
                if (boundary > 0 && boundary < products.length) setFilter('since');
                setState({ status: 'ready', entries, boundary, more: items.length > products.length, loadingMore: false });
                announce?.(`Forecast history for ${name}`);
            } catch (e) {
                if (cancelled) return;
                console.error('Changelog view failed:', e);
                track('changelog-view-fail', { office });
                setState({ status: 'error', message: e?.message || String(e) });
            }
        })();
        return () => { cancelled = true; };
    }, [office, name, attempt, announce, lastVisitId]);

    const loadMore = useCallback(async () => {
        const gen = generation.current;
        setState(s => (s.status === 'ready' ? { ...s, loadingMore: true } : s));
        const { items, products } = data.current;
        const next = items.slice(products.length, products.length + BATCH);
        if (!next.length) { setState(s => (s.status === 'ready' ? { ...s, more: false, loadingMore: false } : s)); return; }
        let fetched;
        try {
            fetched = await fetchProducts(next);
        } catch (e) {
            if (gen === generation.current) setState(s => (s.status === 'ready' ? { ...s, loadingMore: false } : s));
            return;
        }
        // Office changed (or the view reloaded) mid-fetch: drop the results.
        if (gen !== generation.current || data.current.items !== items) return;
        // The last already-fetched product heads the new pairs.
        // A failed product at the batch boundary may leave an unpaired
        // predecessor. Resume at the last usable product so it stays in view.
        const overlapFrom = Math.max(0, products.findLastIndex(Boolean));
        const all = products.concat(fetched);
        data.current = { items, products: all };
        const added = timeline(all.slice(overlapFrom));
        setState(s => {
            if (s.status !== 'ready') return s;
            return {
                ...s,
                entries: s.entries.concat(added),
                more: all.length < items.length,
                loadingMore: false,
            };
        });
    }, []);

    const { items, products } = data.current;
    const latestId = items[0]?.id;
    const entries = state.entries || [];
    const topics = recurringTopics(entries);
    const since = state.boundary > 0 && state.boundary < products.length ? items[state.boundary] : null;
    const choice = filter || 'all';
    const following = topics.includes(choice);
    const visible = following
        ? entries.filter(entry => entry.excerpts.has(choice)).reverse()
        : choice === 'since' && since
            ? entries.filter(entry => items.findIndex(item => item.id === entry.id) < state.boundary)
            : entries;
    const missing = products.some(p => !p);
    // Topic excerpts run in reading order. An older batch prepends to those
    // results, so offer pagination at that end of the timeline.
    const earlier = state.more && choice !== 'since' && (
        <div className="flex justify-center py-5">
            <Button variant="outline" onClick={loadMore} disabled={state.loadingMore} className="min-h-10 shadow-none pointer-coarse:min-h-11">
                {state.loadingMore && <Loader2 className="motion-safe:animate-spin" aria-hidden="true" />}
                Earlier editions
            </Button>
        </div>
    );

    return (
        <>
            {state.status === 'loading' && <ChangelogSkeleton />}

            {state.status === 'error' && (
                <Alert variant="destructive">
                    <AlertTitle>Couldn’t load forecast history</AlertTitle>
                    <AlertDescription>
                        <p>{state.message}</p>
                        <Button variant="outline" size="sm" className="tap-target mt-2" onClick={() => setAttempt(a => a + 1)}>
                            Try again
                        </Button>
                    </AlertDescription>
                </Alert>
            )}

            {state.status === 'ready' && (
                <>
                    {(since || topics.length > 0) && (
                        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-y py-3">
                            <Select value={choice} onValueChange={setFilter}>
                                <SelectTrigger aria-label="Filter forecast history" className="w-full justify-start border-input bg-background font-medium shadow-none hover:bg-accent data-[size=default]:h-10 sm:w-56 pointer-coarse:data-[size=default]:h-11 [&>svg:last-child]:ml-auto">
                                    <ListFilter className="size-4 text-brand" aria-hidden="true" />
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="all">All updates</SelectItem>
                                    {since && <SelectItem value="since">Since your last visit</SelectItem>}
                                    {topics.length > 0 && (
                                        <>
                                            <SelectSeparator />
                                            <SelectGroup>
                                                <SelectLabel>Weather topics</SelectLabel>
                                                {topics.map(topic => <SelectItem key={topic} value={topic}>{topic}</SelectItem>)}
                                            </SelectGroup>
                                        </>
                                    )}
                                </SelectContent>
                            </Select>
                            <span className="text-[13px] leading-5 text-muted-foreground sm:text-sm" role="status" aria-atomic="true">
                                {following ? 'Revised NWS excerpts, oldest first'
                                    : choice === 'since' && since ? `After the ${dateline(since.time, tz)} edition`
                                        : 'Newest first'}
                                <span className="sr-only">. {visible.length} {visible.length === 1 ? 'update' : 'updates'} shown.</span>
                            </span>
                        </div>
                    )}
                    {missing && (
                        <p className="py-3 text-sm text-muted-foreground">
                            Some editions could not be loaded. Comparisons use the nearest available text.
                        </p>
                    )}
                    {following && earlier}
                    {visible.length > 0 ? (
                        <ol role="list" aria-label={following ? `${choice} revisions` : 'Forecast updates'}>
                            {visible.map(entry => (
                                <Entry
                                    key={entry.id}
                                    entry={entry}
                                    excerpt={entry.excerpts.get(choice)}
                                    office={office}
                                    tz={tz}
                                    isLatest={entry.id === latestId}
                                    onOpenEdition={onOpenEdition}
                                />
                            ))}
                        </ol>
                    ) : (
                        <p className="border-t py-6 text-sm text-muted-foreground">
                            No editions are available to compare yet.
                        </p>
                    )}
                    {!following && earlier}
                </>
            )}
        </>
    );
}
