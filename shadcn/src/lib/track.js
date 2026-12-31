// Lightweight usage and failure telemetry via Vercel Web Analytics (the deferred
// /_vercel/insights/script.js in index.html defines window.va). A no-op when
// the script isn't loaded (dev, blockers), and it can never break the page.
// Same contract as the vanilla client's track() (docs/js/app.js), so the
// dashboard's event names carry over: afd-fetch-fail, afd-parse-empty,
// ai-translate-fail, changelog-view-fail.
export function track(name, data) {
    try {
        if (typeof window !== 'undefined' && typeof window.va === 'function') {
            window.va('event', { name, data: data || {} });
        }
    } catch (e) { /* never break the page */ }
}

// One event per UTC day per browser after ten visible seconds. Only the
// interval bucket leaves the browser. No reader ID, edition ID or query.
export function visitDay(now = Date.now()) {
    try {
        const day = Math.floor(now / 86400000);
        const key = 'plaincast-reading-day';
        const prior = Number(localStorage.getItem(key));
        if (prior === day) return;
        localStorage.setItem(key, String(day));
        const gap = day - prior;
        track('forecast-visit', { gap: !prior || gap < 1 ? 'first' : gap === 1 ? 'next_day' : gap <= 7 ? '2_7' : '8_plus' });
    } catch { /* private storage */ }
}

// Ten continuous seconds in the foreground, optionally with a visible
// summary. Cancel on an office change, unmount or backgrounding.
export function visibleReading(doc, report, element = null, ms = 10000) {
    let timer;
    let visible = !element;
    let done = false;
    const schedule = () => {
        clearTimeout(timer);
        if (visible && !doc.hidden && !done) {
            timer = setTimeout(() => {
                done = true;
                if (!doc.hidden) report();
            }, ms);
        }
    };
    let observer;
    if (element && typeof IntersectionObserver !== 'undefined') {
        observer = new IntersectionObserver(([entry]) => {
            visible = entry.isIntersecting && entry.intersectionRatio >= 0.5;
            schedule();
        }, { threshold: 0.5 });
        observer.observe(element);
    }
    doc.addEventListener('visibilitychange', schedule);
    schedule();
    return () => {
        clearTimeout(timer);
        observer?.disconnect();
        doc.removeEventListener('visibilitychange', schedule);
    };
}
