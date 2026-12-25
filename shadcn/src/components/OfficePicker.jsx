import { Check, ChevronDown, LocateFixed, MapPin, Search, X } from 'lucide-react';
import { useId, useMemo, useRef, useState } from 'react';

import { OFFICE_NAMES } from '@data/offices.js';
import { officeChoices } from '@/lib/office-search';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';

// Keep the scrollable list above the on-screen keyboard. Mobile Safari can pan
// the visual viewport without changing the height of a fixed-position dialog.
function fitOnScreen(panel) {
    const screen = window.visualViewport;
    if (!panel || !screen) return;
    const fit = () => {
        panel.style.maxHeight = Math.max(0, screen.height - 20) + 'px';
        panel.style.top = screen.offsetTop + screen.height / 2 + 'px';
    };
    fit();
    screen.addEventListener('resize', fit);
    screen.addEventListener('scroll', fit);
    return () => {
        screen.removeEventListener('resize', fit);
        screen.removeEventListener('scroll', fit);
    };
}

function OfficeSearch({ office, choose, locate }) {
    const [query, setQuery] = useState('');
    const [index, setIndex] = useState(0);
    const search = useRef(null);
    const list = useRef(null);
    const listId = useId();
    const groups = useMemo(() => officeChoices(query, office), [query, office]);
    const codes = groups.flatMap(group => group.codes);
    const active = codes[index];
    const optionId = code => listId + '-' + code;

    function filter(text) {
        setQuery(text);
        setIndex(0);
        list.current.scrollTop = 0;
    }

    // Focus stays on the input, so typing resumes after navigating the list.
    function navigate(event) {
        if (event.nativeEvent.isComposing || !codes.length) return;
        let next;
        switch (event.key) {
            case 'ArrowDown': next = (index + 1) % codes.length; break;
            case 'ArrowUp': next = (index + codes.length - 1) % codes.length; break;
            case 'Enter':
                event.preventDefault();
                choose(active);
                return;
            default: return;
        }
        event.preventDefault();
        setIndex(next);
        document.getElementById(optionId(codes[next]))?.scrollIntoView({ block: 'nearest' });
    }

    return (
        <DialogContent ref={fitOnScreen} showCloseButton={false}
            className="flex h-[35rem] max-h-[94dvh] max-w-[calc(100%-1.25rem)] flex-col gap-0 overflow-y-auto p-0 motion-reduce:animate-none sm:max-w-md"
            onOpenAutoFocus={e => { e.preventDefault(); search.current.focus({ preventScroll: true }); }}
        >
            <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-2 pb-1">
                <DialogTitle className="font-serif text-xl tracking-tight">Choose a forecast office</DialogTitle>
                <DialogClose asChild>
                    <Button variant="ghost" size="icon" className="-mr-2 size-11" aria-label="Close">
                        <X className="size-5" />
                    </Button>
                </DialogClose>
            </div>
            <DialogDescription className="sr-only">
                Search by city, state, region or NWS code. Use the arrow keys to move and Enter to select.
            </DialogDescription>
            <div className="mx-4 flex shrink-0 items-center gap-2 rounded-md border border-input pl-3 focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/25">
                <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <input ref={search} type="text" enterKeyHint="go" role="combobox" aria-expanded={!!codes.length}
                    aria-label="Search offices" aria-autocomplete="list" aria-controls={listId}
                    aria-activedescendant={active ? optionId(active) : undefined}
                    placeholder="City, state or office code" autoComplete="off" autoCapitalize="none" spellCheck={false}
                    value={query} onChange={e => filter(e.target.value)} onKeyDown={navigate}
                    className="h-11 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
                />
                {query && (
                    <Button variant="ghost" size="icon" className="size-11" aria-label="Clear search"
                        onClick={() => { filter(''); search.current.focus(); }}>
                        <X />
                    </Button>
                )}
            </div>
            <Button variant="ghost" className="mx-2 h-11 justify-start text-brand hover:text-brand" onClick={locate}>
                <LocateFixed /> Use my location
            </Button>
            <p role="status" className={codes.length ? 'sr-only' : 'border-t px-5 py-4 text-sm text-muted-foreground'}>
                {codes.length ? query.trim() && groups[0]?.label : 'No matching offices. Try a nearby city or an NWS office code.'}
            </p>
            <div id={listId} ref={list} hidden={!codes.length} role="listbox" aria-label="Forecast offices"
                className="min-h-24 flex-1 overflow-y-auto overscroll-contain border-t px-2 pb-2">
                {groups.map(({ label, codes }) => (
                    <div key={label} role="group" aria-label={label}>
                        <p aria-hidden="true" className="px-3 pt-3 pb-1 text-xs font-medium text-muted-foreground">{label}</p>
                        {codes.map(code => (
                            <div id={optionId(code)} key={code} role="option" aria-selected={code === active}
                                aria-current={code === office ? 'true' : undefined}
                                className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-[15px] hover:bg-muted aria-selected:bg-brand/10 aria-selected:text-brand"
                                onMouseDown={e => e.preventDefault()} onClick={() => choose(code)}>
                                <span className="min-w-0 flex-1 text-pretty">{OFFICE_NAMES[code]}</span>
                                {code === office && <Check className="size-4 text-brand" aria-hidden="true" />}
                                <span className="text-xs font-medium tracking-wide text-muted-foreground">{code}</span>
                            </div>
                        ))}
                    </div>
                ))}
            </div>
        </DialogContent>
    );
}

export function OfficePicker({ office, onPick, selectRef, open, onOpenChange, onLocate }) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogTrigger asChild>
                <Button ref={selectRef} variant="ghost" aria-label={'NWS forecast office, ' + OFFICE_NAMES[office]}
                    className="office-switch h-[38px] min-w-0 shrink gap-1.5 text-[15px] font-medium text-brand hover:text-brand has-[>svg]:px-2 pointer-coarse:min-h-11">
                    <MapPin aria-hidden="true" />
                    <span className="truncate">{OFFICE_NAMES[office]}</span>
                    <ChevronDown className="size-3.5" aria-hidden="true" />
                </Button>
            </DialogTrigger>
            {open && <OfficeSearch office={office}
                choose={code => { onOpenChange(false); if (code !== office) onPick(code); }}
                locate={() => { onOpenChange(false); onLocate(); }}
            />}
        </Dialog>
    );
}
