import { ChevronDown, List } from 'lucide-react';

// A short screen gets one native contents menu, so no sections disappear
// beyond an unmarked horizontal scroll. Wide screens keep the index in sight.
export function SectionNav({ sections, activeKey, onJump }) {
    if (!sections.length) return null;
    return (
        <nav className="contents-nav" aria-label="Sections in this discussion">
            <label className="section-menu">
                <List aria-hidden="true" />
                <span>In this forecast</span>
                <strong>{activeKey || 'Sections'}</strong>
                <ChevronDown aria-hidden="true" />
                <select aria-label="Jump to a forecast section" value="" onChange={e => onJump(e.target.value)}>
                    <option value="" disabled>Jump to a section</option>
                    {sections.map(s => <option key={s.key} value={s.key}>{s.key}</option>)}
                </select>
            </label>
            <div className="section-index">
                <p>In this forecast</p>
                {sections.map(s => (
                    <button key={s.key} type="button" onClick={() => onJump(s.key)}
                        aria-current={activeKey === s.key ? 'true' : undefined} className="pointer-coarse:py-3">
                        {s.key}
                    </button>
                ))}
            </div>
        </nav>
    );
}
