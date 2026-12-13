import { Injectable, OnModuleInit } from '@nestjs/common';
import { promises as fs } from 'fs';
import { dirname } from 'path';

/**
 * Remembers which products (by store+ASIN) were already posted, so the same
 * deal coming from several channels is posted once. Kept in a small JSON file.
 */
@Injectable()
export class SeenStore implements OnModuleInit {
  private seen = new Map<string, number>();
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

  async mark(key: string, now = Date.now()) {
    this.seen.set(key, now);
    for (const [k, t] of this.seen) if (now - t > this.ttlMs) this.seen.delete(k);
    await fs.mkdir(dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify(Object.fromEntries(this.seen)));
  }
}
