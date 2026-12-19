import { expect, it } from 'bun:test';
import { createRateLimit } from '../api/_rate-limit.js';

it('slides per IP, without sharing endpoint budgets or extending a window on rejection', () => {
    const check = createRateLimit(2);
    const other = createRateLimit(1);
    expect(check('a', 0)).toBe(true);
    expect(check('b', 100)).toBe(true);
    expect(check('a', 200)).toBe(true);
    expect(check('a', 59999)).toBe(false);
    expect(other('a', 59999)).toBe(true);
    expect(check('a', 60000)).toBe(true);
    expect(check('a', 60100)).toBe(false);
    expect(check('a', 60200)).toBe(true);
    expect(check('b', 60200)).toBe(true);
    expect(check('b', 60200)).toBe(true);
});
