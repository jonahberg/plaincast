import { Keyboard, Menu, Moon, Newspaper, Share2, Sun, History, Info } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { OFFICE_NAMES } from '@data/offices.js';
import { OfficePicker } from '@/components/OfficePicker';
import { findNearestOffice } from '@/lib/nws';
import { onDemand, useOnDemand } from '@/lib/on-demand';
import { prefetchToasts, toast } from '@/lib/toast';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

const loadShare = onDemand(() => import('@/components/ShareDialog'));
const prefetchShare = () => loadShare().catch(() => {});

export function Header({
    office, shareUrl, issuedAt, brief, onOfficeChange, onShowKbd, onKbdIntent, theme, onToggleTheme, selectRef,
    pickerOpen, onPickerOpenChange, changelogHref, onOpenChangelog, historyView,
}) {
    const [menuOpen, setMenuOpen] = useState(false);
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

    const themeIcon = theme === 'dark' ? <Sun /> : <Moon />;
    return (
        <header className="masthead sticky top-0 z-40 border-b bg-background">
            <div className="mx-auto flex h-full max-w-reading items-center px-5 sm:px-8">
                <a href="/" className="nameplate flex shrink-0 items-center gap-1.5 font-serif font-bold pointer-coarse:min-h-11" aria-label="Plaincast home">
                    <img src="/icon.svg" width="38" height="38" alt="" />
                    Plaincast
                </a>
                <nav aria-label="Site" className="ml-8 hidden h-full shrink-0 items-stretch gap-6 md:flex">
                    <a href={`/o/${office}/`} aria-current={!historyView ? 'page' : undefined}>Forecast</a>
                    <a href={changelogHref} onClick={onOpenChangelog} aria-current={historyView ? 'page' : undefined}>History</a>
                    <a href="/national/">National Desk</a>
                </nav>
                <div className="ml-auto flex min-w-0 items-center pl-2 md:gap-1">
                    <OfficePicker office={office} onPick={onOfficeChange} selectRef={selectRef}
                        open={pickerOpen} onOpenChange={onPickerOpenChange} onLocate={locate} />
                    <div className="hidden h-5 w-px bg-border md:mx-2 md:block" />
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <Button ref={shareTrigger} variant="ghost" aria-label="Share forecast" aria-haspopup="dialog"
                                className="size-11 shrink-0 gap-2 px-0 lg:mr-1 lg:w-auto lg:px-3" onClick={share}
                                onPointerEnter={prefetchShare} onPointerDown={prefetchShare} onFocus={prefetchShare}>
                                <Share2 className="size-[18px]" /><span className="hidden lg:inline">Share</span>
                            </Button>
                        </TooltipTrigger>
                        <TooltipContent>Share this forecast</TooltipContent>
                    </Tooltip>
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <Button variant="ghost" size="icon" onClick={onShowKbd} onPointerEnter={onKbdIntent}
                                onFocus={onKbdIntent} aria-label="Keyboard shortcuts" className="hidden lg:inline-flex pointer-coarse:size-11">
                                <Keyboard />
                            </Button>
                        </TooltipTrigger>
                        <TooltipContent>Keyboard shortcuts</TooltipContent>
                    </Tooltip>
                    <Button variant="ghost" size="icon" onClick={onToggleTheme} aria-label="Toggle dark mode"
                        className="hidden md:inline-flex pointer-coarse:size-11 [&_svg]:size-[18px]">
                        {themeIcon}
                    </Button>
                    <Dialog open={menuOpen} onOpenChange={setMenuOpen}>
                        <DialogTrigger asChild>
                            <Button variant="ghost" size="icon" className="-mr-3 size-11 md:hidden" aria-label="Site menu">
                                <Menu className="size-5" />
                            </Button>
                        </DialogTrigger>
                        <DialogContent aria-describedby={undefined} className="gap-0 p-5">
                            <DialogTitle className="border-b pb-4 font-serif text-2xl tracking-tight">Plaincast</DialogTitle>
                            <nav aria-label="Mobile" className="mobile-links pt-2" onClick={() => setMenuOpen(false)}>
                                {historyView
                                    ? <a href={`/o/${office}/`}><History />Back to the forecast</a>
                                    : <a href={changelogHref} onClick={onOpenChangelog}><History />Forecast history</a>}
                                <a href="/national/"><Newspaper />National Desk</a>
                                <a href="/about"><Info />About Plaincast</a>
                                <button onClick={onToggleTheme}>{themeIcon}Use {theme === 'dark' ? 'light' : 'dark'} mode</button>
                                <button onClick={onShowKbd}><Keyboard />Keyboard shortcuts</button>
                            </nav>
                        </DialogContent>
                    </Dialog>
                </div>
            </div>
            {shareOpen && ShareDialog && (
                <ShareDialog office={office} shareUrl={shareUrl} brief={brief} issuedAt={issuedAt}
                    trigger={shareTrigger} onClose={() => setShareOpen(false)} />
            )}
        </header>
    );
}
