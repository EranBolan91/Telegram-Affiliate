import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SeenStore } from './seen.store';

function store() {
  process.env.SEEN_FILE = join(mkdtempSync(join(tmpdir(), 'seen-')), 'seen.json');
  return new SeenStore();
}

describe('SeenStore', () => {
  it('claims a key only once until it is released', () => {
    const s = store();
    expect(s.claim(['a', 'b', 'a'])).toEqual(['a', 'b']);
    expect(s.claim(['a', 'c'])).toEqual(['c']);
    s.release(['a']);
    expect(s.claim(['a'])).toEqual(['a']);
  });

  it('persists marked keys and reloads them', async () => {
    const s = store();
    await Promise.all([s.markAll(['a']), s.markAll(['b'])]);
    expect(Object.keys(JSON.parse(readFileSync(process.env.SEEN_FILE!, 'utf8'))).sort()).toEqual(['a', 'b']);
    const again = new SeenStore();
    await again.onModuleInit();
    expect(again.claim(['a', 'z'])).toEqual(['z']);
  });

  it('allows reposting after the TTL', async () => {
    const s = store();
    await s.markAll(['a'], 0);
    expect(s.isSeen('a', 71 * 3600_000)).toBe(true);
    expect(s.isSeen('a', 73 * 3600_000)).toBe(false);
  });
});
