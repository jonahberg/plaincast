// The read marker is separate from the offline edition. Refreshing the latter
// must never hide what changed between the reader's visits. No product text,
// visit times, or coordinates are stored here.
function key(office) { return 'plaincast-read:' + office; }

export function readMarker(office) {
    try {
        const saved = JSON.parse(localStorage.getItem(key(office)));
        if (typeof saved?.id === 'string' && Number.isFinite(saved.time)) return saved;
    } catch { /* private browsing, corrupt value */ }
    return null;
}

export function rememberEdition(office, edition) {
    const time = edition?.time?.getTime();
    if (!office || !edition?.id || !Number.isFinite(time)) return;
    try {
        const saved = readMarker(office);
        // A stale tab / stale SSR response must not move a newer marker back.
        if (saved && saved.time >= time) return;
        localStorage.setItem(key(office), JSON.stringify({ id: edition.id, time }));
    } catch { /* storage is optional */ }
}

export function priorEditionId(marker, items) {
    if (!marker || !items?.length) return null;
    const index = items.findIndex(item => item.id === marker.id);
    return index > 0 && items[index].time.getTime() === marker.time ? marker.id : null;
}
