import { randomUUID } from 'node:crypto';

export const RESULTS_KEPT = 100;
export const RESULT_TTL_MS = 30 * 60 * 1000;
export const RESULT_BYTES_KEPT = 8 * 1024 * 1024;
export const RESULT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Finished results, kept briefly so a POST can redirect to a GET that shows them: refreshing that page reloads
 * the result instead of sending the form again. In memory, so a restart forgets them; bounded by count and by
 * total size, evicting the oldest first. The newest result is always kept, so its redirect never comes up empty.
 */
export class ResultStore<T> {
  private readonly entries = new Map<string, { value: T; expiresAt: number; bytes: number }>();
  private bytes = 0;

  constructor(
    private readonly now: () => number,
    private readonly kept = RESULTS_KEPT,
    private readonly ttlMs = RESULT_TTL_MS,
    private readonly bytesKept = RESULT_BYTES_KEPT,
    private readonly sizeOf: (value: T) => number = (value) => Buffer.byteLength(JSON.stringify(value) ?? ''),
  ) {}

  put(value: T): string {
    const id = randomUUID();
    const bytes = this.sizeOf(value);
    this.entries.set(id, { value, expiresAt: this.now() + this.ttlMs, bytes });
    this.bytes += bytes;
    // A Map iterates in insertion order, so the first key is always the oldest.
    while (this.entries.size > 1 && (this.entries.size > this.kept || this.bytes > this.bytesKept)) {
      this.delete(this.entries.keys().next().value!);
    }
    return id;
  }

  get(id: string): T | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.delete(id);
      return undefined;
    }
    return entry.value;
  }

  private delete(id: string) {
    this.bytes -= this.entries.get(id)?.bytes ?? 0;
    this.entries.delete(id);
  }
}
