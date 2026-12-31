import { mkdtempSync, readdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SeenStore } from './seen.store';

describe('SeenStore', () => {
  const original = process.env.SEEN_FILE;
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'seen-'));
    process.env.SEEN_FILE = join(dir, 'seen.json');
  });
  afterEach(() => {
    if (original === undefined) delete process.env.SEEN_FILE;
    else process.env.SEEN_FILE = original;
  });

  it('keeps every product when several are marked at once, and reloads them', async () => {
    const keys = Array.from({ length: 20 }, (_, i) => `amazon.com:${i}`);
    const store = new SeenStore();
    await Promise.all(keys.map((k) => store.mark(k)));
    const again = new SeenStore();
    await again.onModuleInit();
    expect(keys.every((k) => again.isSeen(k))).toBe(true);
    expect(readdirSync(dir)).toEqual(['seen.json']);
  });

  it('allows reposting after the TTL', async () => {
    const store = new SeenStore();
    await store.mark('a', 0);
    expect(store.isSeen('a', 71 * 3600_000)).toBe(true);
    expect(store.isSeen('a', 73 * 3600_000)).toBe(false);
  });
});
