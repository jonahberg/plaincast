import { ArrowLeft, Rss } from 'lucide-react';

import { OFFICE_NAMES } from '@data/offices.js';
import { officeFeedHref } from '@/lib/seo';
import { Skeleton } from '@/components/ui/skeleton';

// The changelog view's frame (back link, title, standfirst) and its loading
// state. They live outside ChangelogView, which loads on demand: App.jsx
// renders the frame around it from the first frame, with this skeleton
// inside until the chunk arrives — the same skeleton ChangelogView then
// shows while its data loads, so nothing on screen moves or flashes.
export function ChangelogFrame({ office, onBack, children }) {
    const name = OFFICE_NAMES[office] || office;
    return (
        <section aria-labelledby="changelog-title" className="min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-x-5 text-sm font-medium text-brand">
                <a
                    href={`/o/${office}/`}
                    onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                        e.preventDefault();
                        onBack();
                    }}
                    className="inline-flex min-h-8 items-center gap-2 underline-offset-4 hover:underline pointer-coarse:min-h-11"
                >
                    <ArrowLeft className="size-4" aria-hidden="true" />
                    Back to the forecast
                </a>
                <a className="inline-flex min-h-8 items-center gap-2 text-muted-foreground underline-offset-4 hover:text-foreground hover:underline pointer-coarse:min-h-11"
                    href={officeFeedHref(office)}>
                    <Rss className="size-3.5" aria-hidden="true" />
                    RSS feed<span className="sr-only"> for {name}</span>
                </a>
            </div>
            <h1 id="changelog-title" className="mt-4 font-serif text-[2.125rem] leading-[1.08] font-semibold tracking-[-0.035em] text-balance [overflow-wrap:anywhere] sm:mt-6 sm:text-5xl lg:text-[3.5rem]">
                {name} forecast history
            </h1>
            <p className="mt-3 mb-6 max-w-[65ch] text-[15px] leading-6 text-pretty text-muted-foreground sm:mb-8 sm:text-base">
                Follow changes by topic or compare the original National Weather Service discussions.
            </p>
            {children}
        </section>
    );
}

export function ChangelogSkeleton() {
    return (
        <div aria-busy="true" aria-label="Loading forecast history">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-y py-3">
                <Skeleton className="h-10 w-full sm:w-56 pointer-coarse:h-11" />
                <Skeleton className="h-5 w-40" />
            </div>
            {[0, 1, 2].map(i => (
                <div key={i} className="grid gap-3 border-b py-6 pl-5 sm:pl-7 md:grid-cols-[12rem_minmax(0,1fr)] md:gap-8 md:py-8">
                    <Skeleton className="h-5 w-44 max-w-full" />
                    <div className="space-y-3">
                        <Skeleton className="h-5 w-full max-w-[37rem]" />
                        <Skeleton className="h-5 w-2/3" />
                        <Skeleton className="h-8 w-52 max-w-full" />
                    </div>
                </div>
            ))}
        </div>
    );
}
