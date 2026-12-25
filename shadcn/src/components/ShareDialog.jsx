import { useEffect, useState } from 'react';
import { Check, Copy, Download, Share2 } from 'lucide-react';
import { OFFICE_NAMES, OFFICE_TIMEZONES } from '@data/offices.js';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { clippingData, renderClipping } from '@/lib/clipping';

function shareFiles(blob, data) {
    try {
        const files = [new File([blob], data.filename, { type: 'image/png' })];
        return navigator.canShare?.({ files, url: data.url }) ? files : null;
    } catch {
        return null;
    }
}

export function ShareDialog({ office, shareUrl, issuedAt, brief, trigger, onClose }) {
    const [data] = useState(() => clippingData({
        city: OFFICE_NAMES[office], timeZone: OFFICE_TIMEZONES[office],
        office, shareUrl, issuedAt, brief,
    }));
    const [image, setImage] = useState(null);
    const [copy, setCopy] = useState('');
    const [shareError, setShareError] = useState(false);
    // The portal mounts after this component. Render only when its canvas exists.
    const [canvas, setCanvas] = useState(null);

    useEffect(() => {
        if (!data.filename || !canvas) return;
        let cancelled = false;
        let href;
        // Prepare the file up front. Waiting for a PNG inside the button
        // handler loses iOS's transient user activation for navigator.share.
        renderClipping(canvas, data).then(blob => {
            if (cancelled) return;
            href = URL.createObjectURL(blob);
            setImage({ href, files: shareFiles(blob, data) });
        }).catch(() => {
            if (!cancelled) setImage({ failed: true });
        });
        return () => {
            cancelled = true;
            if (href) URL.revokeObjectURL(href);
        };
    }, [data, canvas]);

    const copyLink = async () => {
        try {
            await navigator.clipboard.writeText(data.url);
            setCopy('copied');
        } catch {
            setCopy('manual');
        }
    };
    const share = async () => {
        setShareError(false);
        try {
            await navigator.share({
                title: data.title, url: data.url,
                ...(image?.files ? { files: image.files } : {}),
            });
        } catch (error) {
            if (error.name !== 'AbortError') setShareError(true);
        }
    };
    const pending = data.filename && !image;

    return (
        <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
            <DialogContent
                className="max-h-[92dvh] min-w-0 grid-cols-[minmax(0,1fr)] overflow-y-auto p-4 sm:p-6"
                onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus(); }}
            >
                <DialogHeader className="pr-6 text-left">
                    <DialogTitle>{data.filename ? 'Share this edition' : 'Share this link'}</DialogTitle>
                    <DialogDescription>{data.title}{data.stamp && ' · ' + data.stamp}</DialogDescription>
                </DialogHeader>
                {data.filename && !image?.failed && (
                    <div className="flex max-h-[52dvh] justify-center overflow-auto rounded-sm border bg-muted">
                        <canvas ref={setCanvas} className="h-auto w-full self-start bg-white" role="img"
                            aria-label={[data.headline, data.summary, data.watch].filter(Boolean).join(' ')} />
                    </div>
                )}
                <div className="grid gap-2">
                    {navigator.share && (
                        <Button className="min-h-11" disabled={!!pending} onClick={share}>
                            <Share2 />{image?.files ? 'Share image and link' : 'Share link'}
                        </Button>
                    )}
                    <div className="flex flex-wrap gap-2">
                        <Button variant="outline" className="min-h-11 flex-1" onClick={copyLink}>
                            {copy === 'copied' ? <><Check /> Link copied</> : <><Copy /> Copy link</>}
                        </Button>
                        {image?.href && (
                            <Button asChild variant={navigator.share ? 'outline' : 'default'} className="min-h-11 flex-1">
                                <a href={image.href} download={data.filename}><Download /> Save image</a>
                            </Button>
                        )}
                    </div>
                    <div role="status" className="text-sm text-muted-foreground empty:hidden">
                        {pending && 'Preparing image…'}
                        {image?.failed && 'Image unavailable. You can still share the link.'}
                        {shareError && 'Couldn’t open the share sheet. Copy the link instead.'}
                        {copy === 'manual' && (
                            <input className="min-h-11 w-full rounded-md border px-3 text-foreground" readOnly
                                aria-label="Select and copy the forecast link" value={data.url}
                                onFocus={e => e.target.select()} onClick={e => e.target.select()} />
                        )}
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
