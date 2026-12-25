import { describe, expect, it } from 'vitest';
import { PRETTY_JSON_MAX, prettyJson } from '../src/app.js';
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

  it('evicts the oldest results once their total size passes the budget', () => {
    const store = new ResultStore<string>(() => 0, 100, 1000, 10, (value) => value.length);
    const first = store.put('aaaa');
    const second = store.put('bbbb');
    const third = store.put('cccc');
    expect(store.get(first)).toBeUndefined();
    expect(store.get(second)).toBe('bbbb');
    expect(store.get(third)).toBe('cccc');
  });

  it('always keeps the newest result, even one over the budget on its own', () => {
    const store = new ResultStore<string>(() => 0, 100, 1000, 10, (value) => value.length);
    const small = store.put('aa');
    const big = store.put('x'.repeat(50));
    expect(store.get(small)).toBeUndefined();
    expect(store.get(big)).toHaveLength(50);
    const next = store.put('bb');
    expect(store.get(big)).toBeUndefined();
    expect(store.get(next)).toBe('bb');
  });

  it('returns undefined for an unknown id', () => {
    expect(new ResultStore<string>(() => 0).get('00000000-0000-4000-8000-000000000000')).toBeUndefined();
  });
});

describe('prettyJson', () => {
  it('indents ordinary JSON', () => {
    expect(prettyJson('{"a":1}')).toBe('{\n  "a": 1\n}');
  });

  it('keeps the body as sent when indenting would pass the cap', () => {
    const nested = '['.repeat(5000) + ']'.repeat(5000);
    expect(prettyJson(nested)).toBe(nested);
    expect(JSON.stringify(JSON.parse(nested), null, 2).length).toBeGreaterThan(PRETTY_JSON_MAX);
  });

  it('keeps text that is not JSON as sent', () => {
    expect(prettyJson('{oops')).toBe('{oops');
  });
});
