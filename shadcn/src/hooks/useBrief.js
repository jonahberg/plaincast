import { useEffect, useMemo, useState } from 'react';
import { fallbackBrief } from '@/lib/brief';
import { getIssuanceTranslations, peekBrief } from '@/lib/ai';

// The section tabs and the lead share one issuance request. Never display a
// brief from a different edition, even during history / office transitions.
export function useBrief(office, state, boot, tz, excluded) {
    const id = state?.productId;
    const key = id && `${office}|${id}`;
    const stored = boot?.office === office && boot.product.id === id ? boot.brief : null;
    const [loaded, setLoaded] = useState(null);
    const known = stored || (loaded?.key === key ? loaded?.brief : null);
    const canLoad = Boolean(id && !state.offline && state.sections.some(s => s.key !== 'Active Alerts' && !excluded.has(s.key)));
    useEffect(() => {
        if (!canLoad || known) return;
        let cancelled = false;
        // Do not move the reader's paragraph when the cold summary arrives.
        const reveal = () => {
            if (window.scrollY > 80 || cancelled) return;
            window.removeEventListener('scroll', reveal);
            const brief = peekBrief(office, id);
            if (brief) setLoaded({ key, brief });
        };
        getIssuanceTranslations(office, id).then(() => {
            if (cancelled || !peekBrief(office, id)) return;
            if (window.scrollY > 80) window.addEventListener('scroll', reveal, { passive: true });
            else reveal();
        });
        return () => {
            cancelled = true;
            window.removeEventListener('scroll', reveal);
        };
    }, [canLoad, id, key, known, office]);
    return useMemo(() => known ? { ...known, generated: true } : (state ? fallbackBrief(state.sections, tz) : null), [known, state, tz]);
}
