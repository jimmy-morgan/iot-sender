import { randomUUID } from 'node:crypto';

export const RESULTS_KEPT = 100;
export const RESULT_TTL_MS = 30 * 60 * 1000;
export const RESULT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Finished results, kept briefly so a POST can redirect to a GET that shows them: refreshing that page reloads
 * the result instead of sending the form again. In memory, so a restart forgets them.
 */
export class ResultStore<T> {
  private readonly entries = new Map<string, { value: T; expiresAt: number }>();

  constructor(
    private readonly now: () => number,
    private readonly kept = RESULTS_KEPT,
    private readonly ttlMs = RESULT_TTL_MS,
  ) {}

  put(value: T): string {
    const id = randomUUID();
    this.entries.set(id, { value, expiresAt: this.now() + this.ttlMs });
    // A Map iterates in insertion order, so the first key is always the oldest.
    while (this.entries.size > this.kept) this.entries.delete(this.entries.keys().next().value!);
    return id;
  }

  get(id: string): T | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(id);
      return undefined;
    }
    return entry.value;
  }
}
