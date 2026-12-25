import { useId } from 'react';

// A daylight clock. The dotted path is a quadratic from sunrise to sunset.
// The landscape is decorative. The moon is shown only outside daylight,
// without implying a moonrise, moonset or local cloud cover.
export function Horizon({ day, phase }) {
    const id = useId().replace(/:/g, '');
    const t = day?.progress;
    const night = day && t == null;
    const x = t == null ? 228 : 32 + 356 * t;
    const y = t == null ? 48 : 118 - 356 * t * (1 - t);
    const edge = Math.sin(2 * Math.PI * phase) >= 0 ? 1 : -1;
    const terminator = Math.cos(2 * Math.PI * phase);
    const url = key => 'url(#' + id + key + ')';
    return (
        <svg viewBox="0 0 420 218" className="horizon" aria-hidden="true" focusable="false">
            <defs>
                <pattern id={id+'lines'} width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(39)">
                    <path d="M0 0V4" stroke="currentColor" strokeWidth="1.2" />
                </pattern>
                <pattern id={id+'water'} width="40" height="5" patternUnits="userSpaceOnUse">
                    <path d="M0 2h40" stroke="currentColor" strokeWidth="0.85" />
                </pattern>
                <linearGradient id={id+'air'} x1="0" y1="0" x2="0" y2="1">
                    <stop stopColor="var(--air)" stopOpacity=".04" />
                    <stop offset="1" stopColor="var(--air)" stopOpacity=".85" />
                </linearGradient>
            </defs>
            <path fill={url('air')} d="M4 142Q68 8 210 8T416 142Z" />
            {night ? (
                <g>
                    <g fill="var(--muted-foreground)">
                        {[[70,87],[96,50],[165,14],[168,64],[337,68],[131,79],[304,22],[263,80],[355,94],[198,31],[42,102]].map(([a,b],i)=>
                            <circle key={a} cx={a} cy={b} r={i%3===1 ? 1.8 : 1} />)}
                        <path d="m135 36 1.6 5.4L142 43l-5.4 1.6L135 50l-1.6-5.4L128 43l5.4-1.6ZM288 49l1.6 5.4L295 56l-5.4 1.6L288 63l-1.6-5.4L281 56l5.4-1.6Z"/>
                    </g>
                    <g transform={`translate(${x} ${y}) scale(${edge} 1)`}>
                        <circle r="23" fill="#375669" />
                        <path fill="#ffdfa1" d={`M0 -23A23 23 0 0 1 0 23A${23*Math.abs(terminator)} 23 0 0 ${terminator < 0 ? 1 : 0} 0 -23`} />
                    </g>
                </g>
            ) : day ? (
                <>
                    <path d="M32 118Q210 -60 388 118" fill="none" stroke="var(--muted-foreground)" strokeWidth="1.3" strokeDasharray="3 5" />
                    <circle cx={x} cy={y} r="26" fill="none" stroke="#efa33f" strokeOpacity=".55"/>
                    <circle cx={x} cy={y} r="21" fill="#f5ac45" />
                </>
            ) : null}
            <g stroke="var(--ridge-a)" strokeWidth="1.8" strokeLinecap="round" opacity=".85">
                <path d="M16 65h52m-25-6h43m7 0h12M304 82h63m7 0h22m-92-6h17m6 0h45M140 92h45m6 0h11"/>
            </g>
            <path fill="var(--ridge-a)" d="M0 130l30-11 11 2 13-5 6 1 16-6 11 2 15-6 18 1 10-4 20 2 22-8 17 3 26-15 14 5 8-1 13 6 15 1 16 9 70 11 69 24v28H0Z" />
            <path fill="var(--ridge-b)" d="M0 108l16-4 21 8 28 2 24 9 16-1 18 7q18-2 43 3l47-14 19 1 21-9 23-3 12-7 6 1 17-9 16 4 24 14 20 5 49 22v36H0Z" />
            <path fill={url('lines')} opacity=".6" d="M212 119l20 0 21-9 23-3 35-15-22 30-9 6-18 13-55 7-53-10Z"/>
            <path fill="var(--ridge-c)" d="M0 95q27 4 45 22l28 8 35 17q22 3 34 9l40 7q40-20 82-16l60-20 15 1 33-13 10-1 24-11 14-2v80H0Z" />
            <path fill={url('lines')} opacity=".6" d="M0 95q27 4 45 22l28 8 35 17q22 3 34 9l40 7H0Z"/>
            <path fill="var(--ridge-a)" d="M0 154H420V206H0Z" />
            <path fill="var(--background)" opacity=".74" d="M64 154h301l-151 20 86 2-178 22-79-24 142-15Z" />
            <path fill={url('water')} opacity=".55" d="M0 154H420V206H0Z" />
            <path fill="var(--ridge-d)" d="M0 134q22-7 38 0l23 1 30 13 20 2 53 16h-45l-8 3H0ZM420 121l-47 11-31 16-23 2-26 9-22 4h44l10 4-43 4h138Z"/>
            <path fill="var(--ridge-c)" d="M0 179h55l17 3 42 3 48 10 42 3-83 10L0 213ZM420 157l-60 13-49 6-36 10-35 4h180Z"/>
            <path fill="var(--ridge-d)" d="M0 165q38 4 76 20t108 15c70 0 121-28 178-27l58-8v53H0Z" />
            <path fill="none" opacity=".46" stroke="var(--ridge-a)" strokeWidth="1.1" d="M0 174q39 5 68 16t88 15c91 6 141-24 227-26l37-6M0 181c41 3 60 22 135 28 106 10 163-23 245-24l40-5M0 188c24 2 55 16 86 20M0 195l56 13M257 209q105-18 163-22M323 208l97-14M380 208l40-7" />
        </svg>
    );
}
