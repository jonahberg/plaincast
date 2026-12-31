import { useCallback, useEffect, useRef, useState } from 'react';
import { OFFICE_NAMES } from '@data/offices.js';
import { alertStatusSummary } from '@/lib/alert-status';
import { parseSections } from '@/lib/afd';
import { fetchEditionSnapshot } from '@/lib/ai';
import { onDemand } from '@/lib/on-demand';
import { currentRoute, officeUrl } from '@/lib/route';
import {
    dropExpiredAlerts, fetchAFDList, fetchAlerts, fetchChangelog, fetchConditions, fetchProduct, historyItems, isNewerEdition, officeEdition, verifiedChange,
} from '@/lib/nws';
import { loadLastEdition, saveLastEdition } from '@/lib/offline';
import { track } from '@/lib/track';
import { toast } from '@/lib/toast';

const loadDiff = onDemand(() => import('@data/diff.js'));
const HISTORY_LIMIT = 10;
// Conditions that settled without a reading (the endpoint failed or the
// station had none): the almanac shows a dash in the cells it reserved.
const NO_CONDITIONS = Object.freeze({ temp: null, normal: null });

// Parsed product → render state; an unparseable product gets its own
// 'empty' state (a link to the raw text) instead of a blank page. Shared by
// the network load and the boot path, so both render an edition identically.
export function productToState(product, extra) {
    const fullText = product.productText || '';
    const { sections, forecaster } = parseSections(fullText);
    return {
        status: sections.length ? 'ready' : 'empty',
        sections,
        forecaster,
        issuedAt: product.issuanceTime ? new Date(product.issuanceTime) : null,
        fullText,
        productId: product.id || null,
        archived: false,
        offline: false,
        savedAt: null,
        rawUrl: null,
        ...extra,
    };
}

// Same URL historyItems() falls back to for a list item.
export function productUrl(id) {
    return `https://api.weather.gov/products/${encodeURIComponent(id)}`;
}

function sameInstant(a, b) {
    const ta = Date.parse(a);
    const tb = Date.parse(b);
    return Number.isFinite(ta) && Number.isFinite(tb) && ta === tb;
}

// Own all network activity for one reading view. A new generation invalidates
// the previous office's responses, including background refreshes.
export function useForecast({ initial, office, editionId, inChangelog, renderedRoute, announce, setActiveKey }) {
    const [state, setState] = useState(initial.state);
    const [alerts, setAlerts] = useState([]);
    // 'pending' until this load's alerts fetch settles: 'ok' | 'failed'.
    const [alertsStatus, setAlertsStatus] = useState('pending');
    const [severe, setSevere] = useState(false);
    // The boot edition stands in for the list until the revalidation brings
    // it, so the edition picker is in place from the first frame.
    const [editions, setEditions] = useState(() => (initial.boot
        ? [{ id: initial.boot.product.id, url: productUrl(initial.boot.product.id), time: new Date(initial.boot.product.issuanceTime || Date.now()) }]
        : []));
    const [diffs, setDiffs] = useState(null);          // Map(sectionKey → diff result)
    const [conditions, setConditions] = useState(null);
    // A changelog the server already resolved for this issuance renders
    // with the page instead of arriving above it later.
    const [changelog, setChangelog] = useState(() => verifiedChange(initial.boot?.changelog));
    // True while the sentence for the edition on screen is still being
    // fetched: the intro holds its place (src/components/PageIntro.jsx) so
    // the arrival fills in rather than pushing everything below it down.
    const [changelogPending, setChangelogPending] = useState(() => Boolean(initial.boot) && initial.boot.changelog === undefined);
    const [newerEdition, setNewerEdition] = useState(null); // product id of an unseen issuance
    const [offlineNow, setOfflineNow] = useState(!navigator.onLine);

    // Stale responses must never clobber a newer render (the vanilla client's
    // fetchGeneration): every async continuation checks it took the latest turn.
    const generation = useRef(0);
    // The boot edition, until the route moves off it (then every load is a
    // normal network load).
    const bootRef = useRef(initial.boot);

    // Alerts load in parallel and merge in when they arrive — they never hold
    // the forecast back (a slow alerts API used to blank the page). Where
    // they render (status row + the LAST section) keeps that arrival from
    // moving painted content.
    const loadAlerts = useCallback((code, gen, refresh = false) => {
        fetchAlerts(code).then(({ alerts: liveAlerts, severe: severeNow, ok }) => {
            if (gen !== generation.current) return;
            // A failed refresh cannot give the all-clear. Keep unexpired
            // alerts and retry at the existing cadence until the feed recovers.
            if (refresh && !ok) {
                setAlerts(previous => dropExpiredAlerts(previous));
                setAlertsStatus('failed');
                return;
            }
            setAlerts(liveAlerts);
            setSevere(severeNow);
            setAlertsStatus(ok === false ? 'failed' : 'ok');
            if (liveAlerts.length) {
                const summary = alertStatusSummary(liveAlerts);
                if (summary) announce(`${summary.count} ${summary.count === 1 ? 'active alert' : 'active alerts'} for ${OFFICE_NAMES[code]}`);
            }
        });
    }, [announce]);

    // Both calls can start as soon as the edition is known. On a boot
    // page neither needs to wait for the NWS list or the previous edition.
    const loadExtras = useCallback((code, gen, product, fetchChangelogToo) => {
        fetchConditions(code).then(d => {
            // Settled with no reading still settles: the almanac keeps its
            // reserved cells and shows a dash rather than reflowing.
            if (gen === generation.current) setConditions(d || NO_CONDITIONS);
        });
        if (fetchChangelogToo) {
            setChangelogPending(true);
            fetchChangelog(code, product.id).then(d => {
                if (gen !== generation.current) return;
                setChangelogPending(false);
                if (d && (!d.updated || !product.issuanceTime || sameInstant(d.updated, product.issuanceTime))) {
                    setChangelog(d);
                }
            });
        }
    }, []);

    const loadDiffs = useCallback((gen, sections, prevItem) => {
        if (!prevItem) return;
        // The diff engine's chunk loads alongside the previous edition.
        Promise.all([fetchProduct(prevItem.url), loadDiff()]).then(([prev, { computeDiff, renderDiffHTML }]) => {
            if (gen !== generation.current) return;
            const prevSections = parseSections(prev.productText || '').sections;
            const results = computeDiff(prevSections, sections);
            // The "What changed" panel's HTML, for the sections that get one.
            setDiffs(new Map(results.map(r => [r.key, (r.status === 'changed' || r.status === 'added')
                ? { ...r, html: renderDiffHTML(r) }
                : r])));
        }).catch(() => { /* the tabs simply don't appear */ });
    }, []);

    const load = useCallback(async (code, targetEditionId = null) => {
        // Any network load supersedes the served (boot) edition.
        bootRef.current = null;
        const gen = ++generation.current;
        setState({ status: 'loading' });
        setAlerts([]);
        setAlertsStatus('pending');
        setDiffs(null);
        setConditions(null);
        setChangelog(null);
        setChangelogPending(false);
        setNewerEdition(null);
        setActiveKey(null);
        // Per-office state: an offline fallback must never show the previous
        // office's edition list or keep its severe posture.
        setEditions([]);
        setSevere(false);

        loadAlerts(code, gen);

        try {
            const graph = await fetchAFDList(code);
            if (gen !== generation.current) return;
            // An edition opened through forecast history can be older than the compact picker.
            const items = historyItems(graph, targetEditionId ? 40 : HISTORY_LIMIT);
            setEditions(items);
            if (!items.length) throw new Error('No forecast discussions found for this office.');

            let product = null;
            let rawUrl = null;
            let archived = false;
            const target = targetEditionId ? items.find(i => i.id === targetEditionId) : items[0];
            if (target) {
                product = await fetchProduct(target.url);
                rawUrl = target.url;
                archived = target.id !== items[0].id;
            } else {
                // Aged out of NWS retention — a durable server snapshot (if any)
                // keeps old shares from rotting.
                const snap = await fetchEditionSnapshot(code, targetEditionId);
                if (gen !== generation.current) return;
                if (snap) {
                    product = { id: targetEditionId, productText: snap.productText, issuanceTime: snap.issuanceTime };
                    archived = true;
                } else {
                    // Gone for good: show the latest and drop the dead
                    // ?edition= from the address bar (replace, not push — the
                    // stale URL shouldn't sit in history as a second entry).
                    product = await fetchProduct(items[0].url);
                    rawUrl = items[0].url;
                    if (gen !== generation.current) return;
                    history.replaceState(history.state, '', officeUrl(code, null));
                    renderedRoute.current = currentRoute();
                    toast('That edition is no longer available', { description: 'Showing the latest forecast instead.' });
                }
            }
            if (gen !== generation.current) return;
            if (!product) throw new Error('No forecast discussions found for this office.');

            const next = productToState(product, {
                office: code,
                rawUrl,
                productId: product.id || target?.id || null,
                archived,
            });
            setState(next);
            if (next.status === 'empty') {
                track('afd-parse-empty', { office: code });
                announce(`The ${OFFICE_NAMES[code]} forecast couldn't be read`);
                return;
            }
            announce(`Forecast for ${OFFICE_NAMES[code]} loaded`);

            if (!archived) {
                const snapshot = { id: next.productId, productText: next.fullText, issuanceTime: product.issuanceTime };
                saveLastEdition(code, { product: snapshot, rawUrl });
                loadExtras(code, gen, snapshot, true);
                loadDiffs(gen, next.sections, items[1]);
            }
        } catch (e) {
            if (gen !== generation.current) return;
            const backup = await officeEdition(code, targetEditionId);
            if (gen !== generation.current) return;
            const local = loadLastEdition(code);
            const cached = !targetEditionId || local?.product?.id === targetEditionId ? local : null;
            if (backup && !(Date.parse(cached?.product?.issuanceTime) > Date.parse(backup.issuanceTime))) {
                const rawUrl = productUrl(backup.id);
                const recovered = productToState(backup, { office: code, rawUrl, archived: Boolean(targetEditionId) });
                if (recovered.status === 'ready') {
                    setState(recovered);
                    setEditions([{ id: backup.id, url: rawUrl, time: recovered.issuedAt }]);
                    track('afd-recovered', { office: code, source: 'office_page' });
                    if (!targetEditionId) {
                        saveLastEdition(code, { product: backup, rawUrl });
                        loadExtras(code, gen, backup, true);
                    }
                    announce(`Forecast for ${OFFICE_NAMES[code]} loaded`);
                    return;
                }
            }
            track('afd-fetch-fail', { office: code, fallback: cached?.product?.productText ? 'saved' : 'none' });
            // Offline / NWS outage: fall back to the last edition this browser
            // read for this office.
            if (cached?.product?.productText) {
                setState(productToState(cached.product, {
                    office: code,
                    rawUrl: cached.rawUrl || null,
                    offline: true,
                    savedAt: cached.savedAt || null,
                }));
                announce('Offline — showing the last edition you read');
            } else {
                setState({ status: 'error', message: e.message || String(e) });
                announce("Couldn't fetch the forecast");
            }
        }
    }, [announce, loadAlerts, loadExtras, loadDiffs, renderedRoute, setActiveKey]);

    // The boot path's load. The served edition is already on screen, so this
    // never resets state, shows the skeleton, clears alerts or diffs, or
    // re-renders the edition differently. It brings what the server did not
    // embed — the edition list (picker, "What changed" diffs), live alerts
    // and conditions, the offline snapshot — and when a newer issuance exists
    // it offers it through the newer-edition banner instead of swapping the
    // page under the reader.
    const revalidate = useCallback(async (code, boot, bootState) => {
        const gen = ++generation.current;
        loadAlerts(code, gen);
        const bootProduct = boot.product;
        const bootTime = Date.parse(bootProduct.issuanceTime);
        const snapshot = { id: bootProduct.id, productText: bootProduct.productText, issuanceTime: bootProduct.issuanceTime };
        loadExtras(code, gen, snapshot, boot.changelog === undefined);
        try {
            const graph = await fetchAFDList(code);
            if (gen !== generation.current) return;
            const items = historyItems(graph, HISTORY_LIMIT);
            if (!items.length) throw new Error('No forecast discussions found for this office.');
            // The picker lists the edition on screen as the latest it knows,
            // then everything older; a newer one goes to the banner.
            const idx = items.findIndex(i => i.id === bootProduct.id);
            const list = idx >= 0
                ? items.slice(idx)
                : [{ id: bootProduct.id, url: productUrl(bootProduct.id), time: new Date(bootTime) },
                    ...items.filter(i => Number.isFinite(bootTime) && i.time.getTime() < bootTime)];
            setEditions(list);
            if (isNewerEdition(graph[0], bootProduct.id, bootTime)) {
                setNewerEdition(items[0].id);
            }
            announce(`Forecast for ${OFFICE_NAMES[code]} loaded`);
            saveLastEdition(code, { product: snapshot, rawUrl: idx >= 0 ? items[idx].url : productUrl(bootProduct.id) });
            loadDiffs(gen, bootState.sections, list[1]);
        } catch (e) {
            if (gen !== generation.current) return;
            track('afd-refresh-fail', { office: code, fallback: 'served' });
            // The served edition stays on screen. A newer edition this
            // browser saved earlier is offered through the banner ("Read it"
            // runs the normal load, whose offline fallback shows it).
            const cached = loadLastEdition(code);
            const cachedTime = Date.parse(cached?.product?.issuanceTime);
            const cachedIsNewer = Boolean(cached?.product?.id) && cached.product.id !== bootProduct.id
                && Number.isFinite(cachedTime) && Number.isFinite(bootTime) && cachedTime > bootTime;
            if (cachedIsNewer) setNewerEdition(cached.product.id);
            else saveLastEdition(code, { product: snapshot, rawUrl: productUrl(bootProduct.id) });
        }
    }, [announce, loadAlerts, loadExtras, loadDiffs]);

    useEffect(() => {
        if (inChangelog) {
            bootRef.current = null;
            generation.current++; // strand any in-flight forecast load
            return;
        }
        const boot = bootRef.current;
        if (boot && boot.office === office && !editionId) {
            revalidate(office, boot, initial.state);
            return;
        }
        load(office, editionId);
    }, [office, editionId, inChangelog, load, revalidate, initial]);

    // ─── Auto-refresh: a newer edition banner ────────────────────────
    // 10-minute checks, tightened to 2 while a Severe/Extreme Warning is live
    // (forecasters re-issue rapidly in exactly those hours).
    const productId = state.status === 'ready' ? state.productId : null;
    const viewingHistorical = state.status === 'ready' && state.archived;
    useEffect(() => {
        if (!productId || viewingHistorical || inChangelog) return;
        const interval = severe ? 2 * 60 * 1000 : 10 * 60 * 1000;
        const gen = generation.current;
        const timer = setInterval(async () => {
            if (document.hidden || gen !== generation.current) return;
            // Alerts change independently of the discussion. Refresh them
            // even if the list is down or there was no warning at page load.
            loadAlerts(office, gen, true);
            try {
                const graph = await fetchAFDList(office, { force: true });
                // A warning may change the timer interval mid-request.
                // Only a different forecast load supersedes this result.
                if (gen !== generation.current) return;
                const latest = graph[0];
                if (isNewerEdition(latest, productId, state.issuedAt?.getTime())) setNewerEdition(latest.id);
            } catch (e) { /* silent retry next cycle */ }
        }, interval);
        return () => clearInterval(timer);
    }, [office, productId, state.issuedAt, severe, viewingHistorical, inChangelog, loadAlerts]);

    // Online/offline transitions
    useEffect(() => {
        const onOnline = () => { setOfflineNow(false); if (state.offline && !inChangelog) load(office, editionId); };
        const onOffline = () => setOfflineNow(true);
        window.addEventListener('online', onOnline);
        window.addEventListener('offline', onOffline);
        return () => {
            window.removeEventListener('online', onOnline);
            window.removeEventListener('offline', onOffline);
        };
    }, [office, editionId, state.offline, inChangelog, load]);

    return {
        state, editions, viewingHistorical, offlineNow, alerts, alertsStatus, severe,
        conditions, changelog, changelogPending, diffs, newerEdition, setNewerEdition, load,
    };
}
