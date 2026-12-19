// Per-instance sliding window. Each endpoint (and degraded translation)
// gets its own budget. Keep IPs ordered by last accepted request so we
// can expire idle entries from the front without a timer or a full scan.
const MINUTE = 60_000;
const MAX_IPS = 10_000;

export function createRateLimit(maxPerMinute) {
    const byIp = new Map();
    return function check(ip, now = Date.now()) {
        const cutoff = now - MINUTE;
        for (const [key, times] of byIp) {
            if (times.at(-1) > cutoff) break;
            byIp.delete(key);
        }
        const recent = byIp.get(ip)?.filter(t => t > cutoff) ?? [];
        if (recent.length >= maxPerMinute) return false;
        recent.push(now);
        byIp.delete(ip);
        if (byIp.size >= MAX_IPS) byIp.delete(byIp.keys().next().value);
        byIp.set(ip, recent);
        return true;
    };
}

export function clientAddress(req) {
    return req.headers?.['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || 'unknown';
}
