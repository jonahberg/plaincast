import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FileWarning, RefreshCw, WifiOff, X } from 'lucide-react';

import { OFFICE_NAMES, OFFICE_TIMEZONES } from '@data/offices.js';
import { isUntranslatable } from '@data/untranslatable.js';
import { extractTakeaway, hasRealAlerts, reorderSections } from '@/lib/afd';
import { track, visitDay, visibleReading } from '@/lib/track';
import { useLastVisit } from '@/hooks/useLastVisit';
import { useBrief } from '@/hooks/useBrief';
import { primeIssuanceTranslations } from '@/lib/ai';
import { bootFor, readBoot } from '@/lib/boot';
import { ALERTS_KEY, alertStatusSummary, alertStatusVariants, withAlertsSection } from '@/lib/alert-status';
import { currentRoute, officeUrl } from '@/lib/route';
import { headFor } from '@/lib/seo';
import { syncPageHead } from '@/lib/document-head';
import { formatInZone, formatIssueTime, timeAgo } from '@/lib/format';
import { onDemand, useOnDemand } from '@/lib/on-demand';
import { productToState, productUrl, useForecast } from '@/hooks/useForecast';
import { useTheme } from '@/hooks/useTheme';

import { TooltipProvider } from '@/components/ui/tooltip';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { Header } from '@/components/Header';
import { PageIntro } from '@/components/PageIntro';
import { Explainer } from '@/components/Explainer';
import { SectionNav } from '@/components/SectionNav';
import { ForecastSection } from '@/components/ForecastSection';
import { AlertsSection } from '@/components/AlertsSection';
import { Footer } from '@/components/Footer';
import { ChangelogFrame, ChangelogSkeleton } from '@/components/ChangelogFrame';
import { ToasterHost } from '@/components/ToasterHost';
import { ErrorBoundary } from '@/components/ErrorBoundary';

// Chunks fetched on first need, never with the page (src/lib/on-demand.js):
// the changelog view, the shortcuts dialog, and (in useForecast) the diff
// engine behind the "What changed" tabs (its result only exists after the previous edition
// has been fetched anyway). Toasts load the same way (src/lib/toast.js).
const loadChangelog = onDemand(() => import('@/components/ChangelogView'));
const loadKbdDialog = onDemand(() => import('@/components/KbdDialog'));
const prefetch = (get) => () => { get().catch(() => { /* retried when needed */ }); };
const prefetchChangelog = prefetch(loadChangelog);
const prefetchKbdDialog = prefetch(loadKbdDialog);

const OFFICE_KEY = 'plaincast-office';
function initialState() {
    const route = currentRoute();
    if (route.office && OFFICE_NAMES[route.office]) {
        return { office: route.office, editionId: route.edition, view: route.view, fromUrl: true };
    }
    try {
        const saved = localStorage.getItem(OFFICE_KEY);
        if (saved && OFFICE_NAMES[saved]) return { office: saved, editionId: null, view: route.view, fromUrl: false };
    } catch (e) { /* private mode */ }
    return { office: 'LOX', editionId: null, view: route.view, fromUrl: false };
}

// The served page's boot data, when it applies to the route the app opens on
// (src/lib/boot.js): the first render is then the finished edition — no
// skeleton — and its translations are primed so sections render AI text
// from their first frame.
function initialApp() {
    const loc = initialState();
    // Opened on the ledger: its chunk starts now, beside the first render.
    if (loc.view === 'changelog') prefetchChangelog();
    const boot = bootFor(readBoot(), loc);
    if (!boot) return { loc, boot: null, state: { status: 'loading' } };
    const state = productToState(boot.product, {
        office: loc.office,
        rawUrl: productUrl(boot.product.id),
        productId: boot.product.id,
    });
    if (state.status !== 'ready') return { loc, boot: null, state: { status: 'loading' } };
    if (boot.translations) {
        primeIssuanceTranslations(loc.office, boot.product.id, boot.translations, boot.translationsComplete);
    }
    return { loc, boot, state };
}

function LoadingSkeleton() {
    return (
        <div aria-hidden="true">
            <Skeleton className="h-3 w-72 max-w-full" />
            <Skeleton className="mt-4 h-10 w-64 max-w-full" />
            <Skeleton className="mt-7 h-3 w-24" />
            <Skeleton className="mt-3 h-6 w-full" />
            <Skeleton className="mt-2 h-6 w-3/4" />
            <Skeleton className="mt-7 h-4 w-96 max-w-full" />
            <Skeleton className="mt-8 h-14 w-full" />
            <div className="mt-6 flex gap-5">
                {[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-5 w-20" />)}
            </div>
            {[0, 1].map(i => (
                <div key={i} className="mt-4 space-y-3 border-t py-10">
                    <Skeleton className="h-7 w-40" />
                    <Skeleton className="mt-5 h-4 w-full max-w-[37rem]" />
                    <Skeleton className="h-4 w-full max-w-[37rem]" />
                    <Skeleton className="h-4 w-2/3" />
                </div>
            ))}
        </div>
    );
}

export default function App() {
    const { theme, toggle } = useTheme();
    // Computed once: the route, plus the boot edition when the served page
    // carries one for it.
    const [initial] = useState(initialApp);
    // fromUrl: the address bar names an office (/o/CODE/). False at `/`, where
    // the head keeps the homepage's title and canonical.
    const [{ office, editionId, view, fromUrl }, setLocation] = useState(initial.loc);
    const inChangelog = view === 'changelog';
    const [pickerOpen, setPickerOpen] = useState(false);
    const [kbdOpen, setKbdOpen] = useState(false);
    const kbdChunk = useOnDemand(loadKbdDialog, kbdOpen);
    const changelogChunk = useOnDemand(loadChangelog, inChangelog);
    const [activeKey, setActiveKey] = useState(null);
    const [announcement, setAnnouncement] = useState('');

    const selectRef = useRef(null);
    const sectionEls = useRef(new Map());
    const refCallbacks = useRef(new Map());
    const renderedRoute = useRef(currentRoute());

    const announce = useCallback((msg) => setAnnouncement(msg), []);

    const {
        state, editions, viewingHistorical, offlineNow, alerts, alertsStatus, severe,
        conditions, changelog, changelogPending, diffs, newerEdition, setNewerEdition, load,
    } = useForecast({ initial, office, editionId, inChangelog, renderedRoute, announce, setActiveKey });

    // The shortcuts dialog's chunk could not load (offline before it was ever
    // fetched): close rather than stay "open" with nothing on screen. The
    // next open tries again.
    const kbdFailed = Boolean(kbdChunk.error);
    useEffect(() => {
        if (!kbdFailed) return;
        setKbdOpen(false);
        kbdChunk.retry();
    }, [kbdFailed]); // eslint-disable-line react-hooks/exhaustive-deps

    // The served page carries a server-rendered digest (#ssr-root in
    // index.html) for crawlers and no-JS readers; the app supersedes it.
    // Layout effect: gone before the first painted frame with both.
    useLayoutEffect(() => {
        document.getElementById('ssr-root')?.remove();
    }, []);

    const ready = state.status === 'ready' && state.office === office;
    const reading = ready && !inChangelog ? state.productId : null;
    const lastReady = useRef(null);
    useEffect(() => {
        if (!reading) {
            lastReady.current = null;
            return;
        }
        if (lastReady.current !== state) {
            lastReady.current = state;
            track('forecast-ready', { office, source: state.offline ? 'saved' : state.archived ? 'archive' : 'current' });
        }
        return visibleReading(document, () => {
            track('forecast-visible', { office });
            visitDay();
        });
    }, [reading, office, state]);
    const issuedIso = ready && Number.isFinite(state.issuedAt?.getTime()) ? state.issuedAt.toISOString() : null;
    // The canonical page describes the current forecast, even on an archive
    // or history URL. Never date it from an older or offline edition.
    const modified = inChangelog || viewingHistorical || state.offline ? null : issuedIso;
    const head = useMemo(
        () => headFor({ office: fromUrl ? office : null, city: OFFICE_NAMES[office], changelog: inChangelog }),
        [office, inChangelog, fromUrl]
    );
    useEffect(() => {
        // An expired permalink can be removed by useForecast via replaceState.
        const edition = !inChangelog && editionId ? currentRoute().edition : null;
        syncPageHead(document, head, { office, edition, issuedIso: modified });
    }, [head, office, editionId, inChangelog, modified]);

    // ─── Navigation (canonical /o/CODE/ URLs, ?edition= permalinks) ──
    const navigate = useCallback((code, targetEditionId = null, { push = true, view: nextView = null, atHome = false } = {}) => {
        setLocation({ office: code, editionId: nextView ? null : targetEditionId, view: nextView, fromUrl: push || !atHome });
        try { localStorage.setItem(OFFICE_KEY, code); } catch (e) { /* private mode */ }
        if (push) {
            history.pushState({}, '', officeUrl(code, targetEditionId, nextView));
            renderedRoute.current = currentRoute();
        }
        if (!targetEditionId) window.scrollTo({ top: 0 });
    }, []);

    // Switching office keeps the current view (the ledger stays the ledger).
    const changeOffice = useCallback((code) => {
        if (code !== office) track('forecast-action', { action: 'switch_office', office: code });
        navigate(code, null, { view });
    }, [navigate, view, office]);
    const openChangelog = useCallback((e) => {
        if (e && (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0)) return;
        e?.preventDefault();
        track('forecast-action', { action: 'history', office });
        navigate(office, null, { view: 'changelog' });
    }, [navigate, office]);
    const leaveChangelog = useCallback((targetEditionId = null) => {
        navigate(office, targetEditionId);
    }, [navigate, office]);
    const selectEdition = useCallback((id) => {
        track('forecast-action', { action: 'edition', office });
        navigate(office, id && id !== editions[0]?.id ? id : null);
    }, [navigate, office, editions]);

    useEffect(() => {
        const onPop = () => {
            const route = currentRoute();
            // Fragment-only navigation (contents links) also fires popstate.
            if (route.office === renderedRoute.current.office
                && route.edition === renderedRoute.current.edition
                && route.view === renderedRoute.current.view) return;
            renderedRoute.current = route;
            const code = route.office && OFFICE_NAMES[route.office] ? route.office : office;
            navigate(code, route.edition, { push: false, view: route.view, atHome: !route.office });
        };
        window.addEventListener('popstate', onPop);
        return () => window.removeEventListener('popstate', onPop);
    }, [navigate, office]);

    const tz = OFFICE_TIMEZONES[office];
    const lastVisitId = useLastVisit(office, state.productId, editions, ready && !inChangelog && !viewingHistorical && !state.offline);

    // The parsed W/W/A section is only the coded list: live alerts replace it,
    // and a bare "None." section is dropped entirely (quiet offices otherwise
    // get a meaningless card). Section order comes from reorderSections, so
    // the nav is deterministic regardless of fetch timing.
    const displaySections = useMemo(() => {
        if (!ready) return [];
        const filtered = state.sections.filter(s => {
            if (s.key !== ALERTS_KEY) return true;
            if (alerts.length) return false;          // live card replaces it
            return hasRealAlerts(s.text);              // drop the bare "None."
        });
        const sorted = reorderSections(filtered, office, alerts.length > 0);
        // Lead the full discussion with detail instead of repeating the overview.
        // Keep both NWS summaries available in the contents and original tabs.
        const overview = s => ['Messages', 'Synopsis'].includes(s.key);
        const story = s => ['Near Term', 'Short Term', 'Long Term', 'Discussion', 'Update', 'What has changed'].includes(s.key);
        if (!sorted.some(story)) return sorted;
        return [...sorted.filter(story), ...sorted.filter(overview), ...sorted.filter(s => !story(s) && !overview(s))];
    }, [ready, state.sections, alerts.length, office]);

    // Live alerts arrive after the page has painted, so their section goes
    // LAST (an arrival appends below what is on screen) — except while a
    // Severe/Extreme Warning is live, when safety outranks layout stability
    // and it is pinned FIRST. The nav follows the page.
    const alertsFirst = alerts.length > 0 && severe;
    const navSections = useMemo(
        () => withAlertsSection(displaySections.map(s => s.key), { liveAlerts: alerts.length > 0, severe })
            .map(key => ({ key })),
        [displaySections, alerts.length, severe]
    );

    // The intro's alert status line (PageIntro's second meta row).
    const parsedAlertsListed = ready && state.sections.some(s => s.key === ALERTS_KEY && hasRealAlerts(s.text));
    const alertRow = useMemo(() => {
        if (alerts.length) return { kind: 'live', summary: alertStatusSummary(alerts), variants: alertStatusVariants(alerts), severe };
        if (alertsStatus === 'pending') return { kind: 'pending' };
        // The forecaster's coded watch/warning list, with no live match.
        if (parsedAlertsListed) return { kind: 'listed' };
        if (alertsStatus === 'failed') return { kind: 'unavailable' };
        return { kind: 'none' };
    }, [alerts, alertsStatus, parsedAlertsListed, severe]);

    // Sections the shared rule never sends to the model (tables, sections
    // under 25 words: docs/js/untranslatable.js, the same rule the server
    // applies). They are not AI-eligible: no request, no "Summarizing…", no
    // "via Claude" — the regex-expanded NWS text from the first frame.
    const untranslatable = useMemo(
        () => new Set(ready ? state.sections.filter(s => isUntranslatable(s.key, s.text)).map(s => s.key) : []),
        [ready, state.sections]
    );

    const brief = useBrief(office, ready && !inChangelog ? state : null, initial.boot, tz, untranslatable);
    const takeawayHTML = useMemo(
        () => (ready && !brief ? extractTakeaway(state.sections, tz) : ''),
        [ready, state.sections, tz, brief]
    );
    const takeawayFromMessages = ready && state.sections.some(s => s.key === 'Messages');

    const issued = issuedIso
        ? { iso: issuedIso, at: formatIssueTime(state.issuedAt, tz), ago: timeAgo(state.issuedAt),
            short: formatInZone(state.issuedAt, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz, timeZoneName: 'short' }) }
        : null;

    const jumpTo = useCallback((key) => {
        setActiveKey(key);
        const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
        const target = sectionEls.current.get(key);
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    }, []);

    // One reading line below the sticky controls. Observer percentage
    // margins resolve against width and can invert on landscape screens.
    useEffect(() => {
        if (!ready || inChangelog || !('IntersectionObserver' in window)) return;
        let observer;
        const observe = () => {
            observer?.disconnect();
            const line = Math.min(136, Math.floor(innerHeight / 2));
            const below = Math.max(0, innerHeight - line - 2);
            observer = new IntersectionObserver(entries => {
                const hit = entries.find(e => e.isIntersecting);
                if (hit) setActiveKey(hit.target.dataset.sectionKey);
            }, { rootMargin: `-${line}px 0px -${below}px 0px` });
            for (const el of sectionEls.current.values()) observer.observe(el);
        };
        observe();
        window.addEventListener('resize', observe);
        return () => {
            window.removeEventListener('resize', observe);
            observer.disconnect();
        };
    }, [ready, navSections, inChangelog]);

    // Keyboard shortcuts: j/k section hop, / office search, ? help. Skipped
    // while focus is in a form control, including a Radix Select trigger
    // (role=combobox) — there the keys belong to the control.
    useEffect(() => {
        const onKey = (e) => {
            if (e.defaultPrevented) return;
            if (e.target.closest?.('input, textarea, select, [contenteditable], [role="combobox"], [role="listbox"], [role="dialog"], [data-slot="select-trigger"]')) return;
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            if (e.key === '?') {
                e.preventDefault();
                setKbdOpen(o => !o);
            } else if (e.key === '/') {
                e.preventDefault();
                selectRef.current?.focus();
                setPickerOpen(true);
            } else if ((e.key === 'j' || e.key === 'k') && !inChangelog) {
                const keys = navSections.map(s => s.key);
                if (!keys.length) return;
                e.preventDefault();
                const idx = keys.indexOf(activeKey); // -1 lands on the first section
                const next = e.key === 'j'
                    ? keys[Math.min(idx + 1, keys.length - 1)]
                    : keys[Math.max(idx - 1, 0)];
                jumpTo(next);
            }
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [navSections, activeKey, jumpTo, inChangelog]);

    // Stable ref callbacks so memo(ForecastSection) isn't defeated by a fresh
    // closure every render.
    const setSectionRef = useCallback((key) => {
        if (!refCallbacks.current.has(key)) {
            refCallbacks.current.set(key, (el) => {
                if (el) {
                    el.dataset.sectionKey = key;
                    sectionEls.current.set(key, el);
                } else {
                    sectionEls.current.delete(key);
                }
            });
        }
        return refCallbacks.current.get(key);
    }, []);

    const shareUrl = officeUrl(office, ready ? state.productId : null, view).toString();
    const ChangelogView = changelogChunk.mod?.ChangelogView;
    const KbdDialog = kbdChunk.mod?.KbdDialog;
    const changelogHref = officeUrl(office, null, 'changelog').toString();

    return (
        <TooltipProvider delayDuration={200}>
            <div className="flex min-h-svh flex-col">
                <a
                    href="#sections"
                    className="sr-only focus:not-sr-only focus:absolute focus:z-[60] focus:bg-background focus:p-3 focus:text-sm"
                >
                    Skip to forecast
                </a>
                <div className="sr-only" role="status" aria-live="polite">{announcement}</div>

                <Header
                    office={office}
                    shareUrl={shareUrl}
                    brief={brief}
                    issuedAt={issuedIso}
                    historyView={inChangelog}
                    changelogHref={changelogHref}
                    onOpenChangelog={openChangelog}
                    onOfficeChange={changeOffice}
                    onShowKbd={() => setKbdOpen(true)}
                    onKbdIntent={prefetchKbdDialog}
                    theme={theme}
                    onToggleTheme={toggle}
                    selectRef={selectRef}
                    pickerOpen={pickerOpen}
                    onPickerOpenChange={setPickerOpen}
                />

                <main id="sections" className="mx-auto w-full max-w-reading flex-1 px-5 pt-6 pb-8 sm:px-8 sm:pt-10 lg:pt-12">
                    {(offlineNow || (ready && state.offline)) && (
                        <Alert className="mb-6">
                            <WifiOff />
                            <AlertTitle>Offline</AlertTitle>
                            <AlertDescription>
                                {ready && state.offline
                                    ? `Showing the last edition you read${state.savedAt ? ` (saved ${timeAgo(new Date(state.savedAt))})` : ''}.`
                                    : 'Your connection dropped — the forecast may be stale.'}
                            </AlertDescription>
                        </Alert>
                    )}

                    {newerEdition && ready && !inChangelog && (
                        // Floats over the bottom of the viewport instead of
                        // entering the page flow above the forecast: it can
                        // arrive at any moment (the poll, or the boot path's
                        // revalidation finding a newer issuance than the
                        // served page), and must not push the text the
                        // reader is on.
                        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40">
                            <div role="status" className="edition-notice pointer-events-auto">
                                <Button variant="ghost" onClick={() => {
                                    window.scrollTo({ top: 0 });
                                    setNewerEdition(null);
                                    if (editionId) navigate(office);
                                    else load(office, null);
                                }}>
                                    <RefreshCw /> Read the new forecast
                                </Button>
                                <Button variant="ghost" size="icon" aria-label="Dismiss" onClick={() => setNewerEdition(null)}>
                                    <X />
                                </Button>
                            </div>
                        </div>
                    )}

                    {inChangelog && (
                        <ErrorBoundary scoped resetKey={`changelog|${office}`}>
                            {/* The frame is here, not in the on-demand
                                ChangelogView, so it is in place from the
                                first frame; the skeleton holds the body
                                until the chunk arrives. */}
                            <ChangelogFrame office={office} onBack={() => leaveChangelog(null)}>
                                {ChangelogView ? (
                                    <ChangelogView
                                        lastVisitId={lastVisitId}
                                        office={office}
                                        announce={announce}
                                        onOpenEdition={(id) => leaveChangelog(id)}
                                    />
                                ) : changelogChunk.error ? (
                                    <Alert variant="destructive">
                                        <AlertTitle>Couldn't load the changelog</AlertTitle>
                                        <AlertDescription>
                                            <p>Check your connection and try again.</p>
                                            <Button variant="outline" size="sm" className="tap-target mt-2" onClick={changelogChunk.retry}>
                                                Try again
                                            </Button>
                                        </AlertDescription>
                                    </Alert>
                                ) : (
                                    <ChangelogSkeleton />
                                )}
                            </ChangelogFrame>
                        </ErrorBoundary>
                    )}

                    {!inChangelog && state.status === 'loading' && (
                        <div aria-busy="true" aria-label="Loading the forecast">
                            <LoadingSkeleton />
                        </div>
                    )}

                    {!inChangelog && state.status === 'error' && (
                        <Alert variant="destructive">
                            <AlertTitle>Couldn't fetch the forecast</AlertTitle>
                            <AlertDescription>
                                <p>{state.message}</p>
                                <Button variant="outline" size="sm" className="tap-target mt-2" onClick={() => load(office, editionId)}>
                                    Try again
                                </Button>
                            </AlertDescription>
                        </Alert>
                    )}

                    {!inChangelog && state.status === 'empty' && (
                        <Alert>
                            <FileWarning />
                            <AlertTitle>This forecast couldn't be decoded</AlertTitle>
                            <AlertDescription>
                                <p>
                                    The {OFFICE_NAMES[office]} office issued a discussion Plaincast couldn't split
                                    into sections — its format may be unusual this time.
                                </p>
                                <p className="mt-2 flex flex-wrap gap-2">
                                    {state.rawUrl && (
                                        <Button asChild size="sm" className="tap-target">
                                            <a href={state.rawUrl} target="_blank" rel="noopener noreferrer">
                                                Read the original NWS text
                                            </a>
                                        </Button>
                                    )}
                                    <Button variant="outline" size="sm" className="tap-target" onClick={() => load(office, editionId)}>
                                        Try again
                                    </Button>
                                </p>
                                {!state.rawUrl && state.fullText && (
                                    <pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-4 font-mono text-xs leading-6">
                                        {state.fullText}
                                    </pre>
                                )}
                            </AlertDescription>
                        </Alert>
                    )}

                    {!inChangelog && ready && (
                        <ErrorBoundary scoped resetKey={`forecast|${office}|${state.productId}`}>
                            <PageIntro
                                office={office}
                                takeawayHTML={takeawayHTML}
                                takeawayFromMessages={takeawayFromMessages}
                                forecaster={state.forecaster}
                                issued={issued}
                                conditions={conditions}
                                conditionsExpected={!state.offline && !offlineNow}
                                brief={brief}
                                lastVisitId={lastVisitId}
                                changelog={changelog}
                                changelogPending={changelogPending && !viewingHistorical}
                                editions={editions}
                                currentEditionId={viewingHistorical ? state.productId : null}
                                onSelectEdition={selectEdition}
                                viewingHistorical={viewingHistorical}
                                changelogHref={changelogHref}
                                onOpenChangelog={openChangelog}
                                onChangelogIntent={prefetchChangelog}
                                alertRow={alertRow}
                                onJumpToAlerts={() => jumpTo(ALERTS_KEY)}
                            />

                            <div className="discussion-layout">
                                <SectionNav sections={navSections} activeKey={activeKey || navSections[0]?.key} onJump={jumpTo} />
                                <div className="mt-2">
                                    {alertsFirst && (
                                        <AlertsSection
                                            alerts={alerts}
                                            office={office}
                                            sectionRef={setSectionRef(ALERTS_KEY)}
                                        />
                                    )}
                                    {displaySections.map(section => (
                                        <ForecastSection
                                            key={`${office}-${state.productId}-${section.key}`}
                                            section={section}
                                            office={office}
                                            productId={state.productId}
                                            issuanceTime={issuedIso}
                                            aiEligible={section.key !== 'Active Alerts' && !state.offline && !untranslatable.has(section.key)}
                                            diff={diffs?.get(section.key) || null}
                                            sectionRef={setSectionRef(section.key)}
                                        />
                                    ))}
                                    {!alertsFirst && (
                                        <AlertsSection
                                            alerts={alerts}
                                            office={office}
                                            sectionRef={setSectionRef(ALERTS_KEY)}
                                        />
                                    )}
                                </div>
                            </div>
                            <Explainer />
                        </ErrorBoundary>
                    )}
                </main>

                <Footer office={office} rawUrl={!inChangelog && ready ? state.rawUrl : null} />
            </div>
            {KbdDialog && <KbdDialog open={kbdOpen} onOpenChange={setKbdOpen} />}
            <ToasterHost theme={theme} />
        </TooltipProvider>
    );
}
