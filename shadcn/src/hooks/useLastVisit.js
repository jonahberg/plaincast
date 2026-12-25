import { useEffect, useState } from 'react';
import { priorEditionId, readMarker, rememberEdition } from '@/lib/visit';

// Keep the marker we saw on arrival when going to history and back, even
// though the browser has already recorded this edition for the next visit.
export function useLastVisit(office, currentId, editions, enabled) {
    const [markers, setMarkers] = useState(() => new Map([[office, readMarker(office)]]));
    useEffect(() => {
        if (!markers.has(office)) {
            const marker = readMarker(office);
            setMarkers(previous => new Map(previous).set(office, marker));
            return;
        }
        if (!enabled || !currentId || editions[0]?.id !== currentId) return;
        // An office change briefly renders with the old office's product
        // while useForecast starts the new load. Wait for a visible reading.
        const timer = setTimeout(() => {
            if (!document.hidden) rememberEdition(office, editions[0]);
        }, 800);
        const visible = () => {
            if (!document.hidden) rememberEdition(office, editions[0]);
        };
        document.addEventListener('visibilitychange', visible);
        return () => {
            clearTimeout(timer);
            document.removeEventListener('visibilitychange', visible);
        };
    }, [office, currentId, editions, enabled, markers]);

    return priorEditionId(markers.get(office), editions);
}
