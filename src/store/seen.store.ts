import { Injectable, OnModuleInit } from '@nestjs/common';
import { promises as fs } from 'fs';
import { dirname } from 'path';

/**
 * Remembers which products (by store+ASIN) were already posted, so the same
 * deal coming from several channels is posted once. Kept in a small JSON file.
 *
 * Products being posted right now are "claimed" in memory, so a second copy of
 * the deal that arrives while the first one is still being published is
 * treated as a duplicate too.
 */
@Injectable()
export class SeenStore implements OnModuleInit {
  private seen = new Map<string, number>();
  private readonly pending = new Set<string>();
  private writing: Promise<void> = Promise.resolve();
  private readonly file = process.env.SEEN_FILE ?? 'data/seen.json';
  private readonly ttlMs = Number(process.env.REPOST_AFTER_HOURS ?? 72) * 3600_000;

  async onModuleInit() {
    try {
      const raw = JSON.parse(await fs.readFile(this.file, 'utf8')) as Record<string, number>;
      this.seen = new Map(Object.entries(raw));
    } catch {
      /* first run */
    }
  }

  isSeen(key: string, now = Date.now()): boolean {
    const t = this.seen.get(key);
    return t !== undefined && now - t < this.ttlMs;
  }

  /**
   * Returns the keys that are neither posted recently nor being posted now,
   * and claims them. Synchronous, so two messages can't claim the same key.
   * Every claimed key must later be passed to `markAll` or `release`.
   */
  claim(keys: string[], now = Date.now()): string[] {
    const fresh = [...new Set(keys)].filter((k) => !this.pending.has(k) && !this.isSeen(k, now));
    for (const k of fresh) this.pending.add(k);
    return fresh;
  }

  /** Gives up claimed keys (e.g. publishing failed), so a later copy can be posted. */
  release(keys: string[]) {
    for (const k of keys) this.pending.delete(k);
  }

  async mark(key: string, now = Date.now()) {
    await this.markAll([key], now);
  }

  async markAll(keys: string[], now = Date.now()) {
    for (const k of keys) {
      this.seen.set(k, now);
      this.pending.delete(k);
    }
    for (const [k, t] of this.seen) if (now - t > this.ttlMs) this.seen.delete(k);
    await this.persist();
  }

  /** Writes one at a time (tmp file + rename), so concurrent marks can't corrupt the file. */
  private persist(): Promise<void> {
    const write = async () => {
      await fs.mkdir(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(Object.fromEntries(this.seen)));
      await fs.rename(tmp, this.file);
    };
    this.writing = this.writing.then(write, write);
    return this.writing;
  }
}
