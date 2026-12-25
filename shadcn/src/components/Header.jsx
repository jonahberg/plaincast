import { CloudSun, Github, Keyboard, LocateFixed, Moon, Newspaper, Share2, Sun } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { OFFICE_NAMES } from '@data/offices.js';
import { OFFICE_GROUPS } from '@/lib/offices-groups';
import { findNearestOffice } from '@/lib/nws';
import { onDemand, useOnDemand } from '@/lib/on-demand';
import { prefetchToasts, toast } from '@/lib/toast';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import {
    Select,
    SelectContent,
    SelectGroup,
    SelectItem,
    SelectLabel,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

const loadShare = onDemand(() => import('@/components/ShareDialog'));
const prefetchShare = () => loadShare().catch(() => {});

export function Header({
    office, shareUrl, issuedAt, brief, onOfficeChange, onShowKbd, onKbdIntent, theme, onToggleTheme, selectRef,
    pickerOpen, onPickerOpenChange,
}) {
    // After a pick, focus must NOT return to the trigger: a focused trigger
    // swallows the j/k shortcuts (and, before select.jsx blocked it, typeahead-
    // switched offices on them). Escape still restores focus normally.
    const justPicked = useRef(false);
    const pick = (code) => {
        justPicked.current = true;
        onOfficeChange(code);
    };

    const [shareOpen, setShareOpen] = useState(false);
    const shareTrigger = useRef(null);
    const shareChunk = useOnDemand(loadShare, shareOpen);
    const ShareDialog = shareChunk.mod?.ShareDialog;
    useEffect(() => setShareOpen(false), [shareUrl]);
    useEffect(() => {
        if (shareOpen && shareChunk.error) {
            toast.error('Couldn’t open sharing. Try again.');
            setShareOpen(false);
        }
    }, [shareOpen, shareChunk.error]);
    const share = () => {
        if (shareChunk.error) shareChunk.retry();
        setShareOpen(true);
    };

    const locate = () => {
        if (!navigator.geolocation) {
            toast.error('Geolocation is not available in this browser');
            return;
        }
        navigator.geolocation.getCurrentPosition(
            (pos) => {
                const detected = findNearestOffice(pos.coords.latitude, pos.coords.longitude);
                if (!detected) return;
                if (detected === office) {
                    toast.success(`${OFFICE_NAMES[detected]} (${detected}) is already your nearest office`);
                    return;
                }
                onOfficeChange(detected);
                toast.success(`Showing ${OFFICE_NAMES[detected]} (${detected}), your nearest office`);
            },
            () => toast.error("Couldn't read your location"),
            { timeout: 8000 }
        );
    };

    return (
        <header className="sticky top-0 z-50 w-full border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
            {/* Aligned to the 46rem reading column. Phone budget: icon-only
                wordmark, the National Desk as an icon in the site nav's slot,
                a flexible picker (the office name only; the h1 below carries
                the code), and locate/share/theme.
                shortcuts + GitHub return at sm (the footer carries the GitHub
                link at every width). The picker flexes to whatever the column
                leaves (capped at 14rem); at md+, where the text nav replaces
                the icon, the icon buttons tighten to 32px so the longest
                office names still fit it. On a touch screen the last icon's
                target runs into the gutter, as the wordmark's does on the
                left, so both glyphs sit on the column edge. */}
            <div className="mx-auto flex h-14 max-w-reading items-center gap-2 max-[374px]:gap-0 px-4 sm:px-6">
                <a href="/" className="flex shrink-0 items-center gap-2 font-semibold pointer-coarse:-ml-3 pointer-coarse:min-h-11 pointer-coarse:px-3" aria-label="Plaincast home">
                    <CloudSun className="size-5" aria-hidden="true" />
                    <span className="hidden sm:inline">Plaincast</span>
                </a>

                <Separator orientation="vertical" className="hidden !h-5 sm:block" />

                {/* Same site nav as the server-rendered pages' header
                    (api/_page-shell.html), as text from md. Below md the
                    picker needs the room, so the National Desk is the icon
                    link just before this (and the footer link at every
                    width); the wordmark is the way to the forecast. */}
                <Tooltip>
                    <TooltipTrigger asChild>
                        <Button variant="ghost" size="icon" asChild className="md:hidden pointer-coarse:size-11">
                            <a href="/national/" aria-label="The National Desk: where the weather is today">
                                <Newspaper />
                            </a>
                        </Button>
                    </TooltipTrigger>
                    <TooltipContent>The National Desk</TooltipContent>
                </Tooltip>

                <nav aria-label="Site" className="hidden shrink-0 items-center gap-1 md:flex">
                    <a href="/" aria-current="page" className="inline-flex h-8 items-center whitespace-nowrap rounded-md pointer-coarse:h-11 bg-accent px-2.5 text-sm font-medium text-foreground">
                        Forecast
                    </a>
                    <a href="/national/" className="inline-flex h-8 items-center whitespace-nowrap rounded-md pointer-coarse:h-11 px-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground">
                        National Desk
                    </a>
                </nav>

                <Select value={office} onValueChange={pick} open={pickerOpen} onOpenChange={onPickerOpenChange}>
                    <SelectTrigger
                        ref={selectRef}
                        size="sm"
                        className="w-auto min-w-0 flex-1 *:data-[slot=select-value]:min-w-0 max-sm:gap-1.5 max-sm:px-2.5 sm:max-w-56 md:px-2.5 pointer-coarse:data-[size=sm]:h-11"
                        aria-label="NWS forecast office"
                    >
                        {/* One line, ending in an ellipsis when the name is
                            longer than the room (never clipped mid-letter). */}
                        <SelectValue placeholder="Choose an office">
                            <span className="min-w-0 truncate">
                                {OFFICE_NAMES[office]}<span className="hidden sm:inline"> ({office})</span>
                            </span>
                        </SelectValue>
                    </SelectTrigger>
                    <SelectContent
                        onCloseAutoFocus={(e) => {
                            if (!justPicked.current) return;
                            justPicked.current = false;
                            e.preventDefault();
                        }}
                    >
                        {OFFICE_GROUPS.map(group => (
                            <SelectGroup key={group.label}>
                                <SelectLabel>{group.label}</SelectLabel>
                                {group.codes.map(code => (
                                    <SelectItem key={code} value={code}>
                                        {OFFICE_NAMES[code]} ({code})
                                    </SelectItem>
                                ))}
                            </SelectGroup>
                        ))}
                    </SelectContent>
                </Select>

                <div className="ml-auto flex shrink-0 items-center gap-0.5 md:gap-0 pointer-coarse:-mr-3 pointer-coarse:gap-0">
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <Button
                                variant="ghost" size="icon" onClick={locate} aria-label="Use my location" className="md:size-8 pointer-coarse:size-11"
                                onPointerEnter={prefetchToasts} onPointerDown={prefetchToasts} onFocus={prefetchToasts}
                            >
                                <LocateFixed />
                            </Button>
                        </TooltipTrigger>
                        <TooltipContent>Find my nearest office</TooltipContent>
                    </Tooltip>
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <Button
                                ref={shareTrigger} variant="ghost" size="icon" onClick={share} aria-label="Share forecast" aria-haspopup="dialog"
                                className="md:size-8 pointer-coarse:size-11"
                                onPointerEnter={prefetchShare} onPointerDown={prefetchShare} onFocus={prefetchShare}
                            >
                                <Share2 />
                            </Button>
                        </TooltipTrigger>
                        <TooltipContent>Share this forecast</TooltipContent>
                    </Tooltip>
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <Button
                                variant="ghost" size="icon" onClick={onShowKbd}
                                onPointerEnter={onKbdIntent} onFocus={onKbdIntent}
                                aria-label="Keyboard shortcuts" className="hidden sm:inline-flex md:size-8 pointer-coarse:size-11"
                            >
                                <Keyboard />
                            </Button>
                        </TooltipTrigger>
                        <TooltipContent>Keyboard shortcuts</TooltipContent>
                    </Tooltip>
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <Button variant="ghost" size="icon" asChild className="hidden sm:inline-flex md:size-8 pointer-coarse:size-11">
                                <a
                                    href="https://github.com/jonahberg/plaincast"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    aria-label="Source on GitHub"
                                >
                                    <Github />
                                </a>
                            </Button>
                        </TooltipTrigger>
                        <TooltipContent>Source on GitHub</TooltipContent>
                    </Tooltip>
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <Button variant="ghost" size="icon" onClick={onToggleTheme} aria-label="Toggle dark mode" className="md:size-8 pointer-coarse:size-11">
                                {theme === 'dark' ? <Sun /> : <Moon />}
                            </Button>
                        </TooltipTrigger>
                        <TooltipContent>Toggle theme</TooltipContent>
                    </Tooltip>
                </div>
            </div>
            {shareOpen && ShareDialog && (
                <ShareDialog office={office} shareUrl={shareUrl} brief={brief} issuedAt={issuedAt}
                    trigger={shareTrigger} onClose={() => setShareOpen(false)} />
            )}
        </header>
    );
}
