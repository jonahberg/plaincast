import { describe, test, expect, spyOn } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as model from '../api/_model.js';

// Every model call writes one line to the function logs, so tokens and replies
// cut off at maxOutputTokens (finishReason 'length') can be counted per endpoint.

describe('logModelCall', () => {
    test('logs the endpoint, finish reason and usage on one line, and none of the text', () => {
        const log = spyOn(console, 'log').mockImplementation(() => {});
        try {
            model.logModelCall('translate', {
                text: 'Rain moves in after midnight.',
                finishReason: 'length',
                usage: { inputTokens: 900, outputTokens: 2048 },
            });
            expect(log).toHaveBeenCalledTimes(1);
            expect(log.mock.calls[0].join(' ')).toBe(
                '[model] {"endpoint":"translate","finishReason":"length","usage":{"inputTokens":900,"outputTokens":2048}}',
            );
        } finally {
            log.mockRestore();
        }
    });

    test('a result with no usage still logs, with nulls', () => {
        const log = spyOn(console, 'log').mockImplementation(() => {});
        try {
            model.logModelCall('changelog', {});
            expect(log.mock.calls[0].join(' ')).toBe('[model] {"endpoint":"changelog","finishReason":null,"usage":null}');
        } finally {
            log.mockRestore();
        }
    });
});

describe('model calls in api/', () => {
    test('each one is followed by its log line', () => {
        const dir = join(import.meta.dir, '..', 'api');
        let calls = 0;
        const unlogged = [];
        for (const name of readdirSync(dir)) {
            if (!name.endsWith('.js')) continue;
            const source = readFileSync(join(dir, name), 'utf8');
            const made = source.split('await generateText(').length - 1;
            if (made === 0) continue;
            calls += made;
            const logged = source.split('logModelCall(').length - 1;
            if (logged !== made) unlogged.push(`${name}: ${made} model call(s), ${logged} log line(s)`);
        }
        expect(calls).toBeGreaterThan(0);
        expect(unlogged).toEqual([]);
    });
});
