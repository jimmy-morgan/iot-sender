import { describe, expect, it } from 'vitest';
import { RESULT_ID_PATTERN, ResultStore } from '../src/results.js';

describe('ResultStore', () => {
  it('returns what was put under a random UUID', () => {
    const store = new ResultStore<string>(() => 0);
    const id = store.put('run');
    expect(id).toMatch(RESULT_ID_PATTERN);
    expect(store.get(id)).toBe('run');
    expect(store.get(id)).toBe('run');
  });

  it('forgets a result once its time is up', () => {
    let now = 0;
    const store = new ResultStore<string>(() => now, 10, 1000);
    const id = store.put('run');
    now = 999;
    expect(store.get(id)).toBe('run');
    now = 1000;
    expect(store.get(id)).toBeUndefined();
  });

  it('keeps only the newest results', () => {
    const store = new ResultStore<number>(() => 0, 2);
    const [first, second, third] = [1, 2, 3].map((value) => store.put(value));
    expect(store.get(first!)).toBeUndefined();
    expect(store.get(second!)).toBe(2);
    expect(store.get(third!)).toBe(3);
  });

  it('returns undefined for an unknown id', () => {
    expect(new ResultStore<string>(() => 0).get('00000000-0000-4000-8000-000000000000')).toBeUndefined();
  });
});
