import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createItalyGroup, italyBlockers, italySettings } from './italy';

const READY = {
  BOT_TOKEN: 't',
  TARGET_CHAT: '@israel',
  AMAZON_TAGS: 'amazon.com=me-20,amazon.de=mede-21',
  DISCLOSURE: '#מודעה',
  REMOVE_LINES: 'hebrew ad',
  DRY_RUN: 'false',
  POST_INTERVAL_MS: '0',
  IT_SOURCE_CHANNELS: '@offerte, altre',
  IT_TARGET_CHAT: '@italia',
  IT_AMAZON_TAG: 'meit-21',
  IT_DRY_RUN: 'false',
};
const config = (extra: Partial<typeof READY> = {}) => new ConfigService({ ...READY, ...extra });
const post = (url: string) => ({ source: '@offerte', text: `Cuffie a 19,99 €\n${url}`, extraUrls: [] });

describe('Italian group', () => {
  let fetchMock: jest.SpyInstance;
  let logged: string[];
  const originalSeen = process.env.SEEN_FILE;

  beforeEach(() => {
    process.env.SEEN_FILE = join(mkdtempSync(join(tmpdir(), 'it-')), 'seen.json');
    logged = [];
    jest.spyOn(Logger.prototype, 'log').mockImplementation((m) => void logged.push(String(m)));
    jest.spyOn(Logger.prototype, 'warn').mockImplementation((m) => void logged.push(String(m)));
    fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async () => new Response('{"ok":true}'));
  });
  afterEach(() => {
    jest.restoreAllMocks();
    if (originalSeen === undefined) delete process.env.SEEN_FILE;
    else process.env.SEEN_FILE = originalSeen;
  });

  it('is off without source channels', async () => {
    expect(await createItalyGroup(config({ IT_SOURCE_CHANNELS: ' ' }))).toBeNull();
  });

  it('posts amazon.it deals to the Italian chat with the Italian tag and texts', async () => {
    const group = await createItalyGroup(config());
    expect(group!.channels).toEqual(['@offerte', 'altre']);
    expect(await group!.relay.handle(post('https://www.amazon.it/dp/B0ABCDEF12?tag=altro-21'))).toBe('posted');
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sent.chat_id).toBe('@italia');
    expect(sent.text).toBe(
      '<b>Pubblicità</b>\n\nCuffie a 19,99 €\n\n' +
        '👉 <a href="https://www.amazon.it/dp/B0ABCDEF12?tag=meit-21">Acquista su Amazon</a>\n\n' +
        '<i>In qualità di Affiliato Amazon io ricevo un guadagno dagli acquisti idonei.</i>',
    );
  });

  it('ignores other stores, even those the main group has a tag for', async () => {
    const group = await createItalyGroup(config());
    expect(await group!.relay.handle(post('https://www.amazon.de/dp/B0ABCDEF12'))).toBe('no-links');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['no tag', { IT_AMAZON_TAG: '' }, /IT_AMAZON_TAG is empty/],
    ["another store's tag", { IT_AMAZON_TAG: 'mede-21' }, /amazon\.de tag/],
    ['a US tag', { IT_AMAZON_TAG: 'other-20' }, /not an amazon\.it tag/],
    ['no target chat', { IT_TARGET_CHAT: '' }, /IT_TARGET_CHAT is empty/],
    ['the Israeli chat as target', { IT_TARGET_CHAT: '@Israel' }, /same chat/],
  ])('only logs, never posts, with %s', async (_name, extra, reason) => {
    const group = await createItalyGroup(config(extra));
    await group!.relay.handle(post('https://www.amazon.it/dp/B0ABCDEF12'));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(logged.join('\n')).toMatch(reason);
    expect(logged.join('\n')).toContain('[DRY_RUN]');
    expect(logged.join('\n')).not.toContain('tag=mede-21');
  });

  it('needs both dry-run switches off, and treats a missing one as on', () => {
    const dry = (extra: object) => italySettings(config(extra))!.get('DRY_RUN');
    expect(dry({})).toBe('false');
    expect(dry({ DRY_RUN: 'true' })).toBe('true');
    expect(dry({ IT_DRY_RUN: 'true' })).toBe('true');
    expect(dry({ IT_DRY_RUN: undefined })).toBe('true');
    expect(dry({ DRY_RUN: undefined })).toBe('true');
  });

  it('accepts an amazon.it tag that is also listed in AMAZON_TAGS', () => {
    expect(italyBlockers(config({ AMAZON_TAGS: 'amazon.it=meit-21' }))).toEqual([]);
  });

  it('never inherits the main group\'s own settings', () => {
    const it = italySettings(config())!;
    expect(it.get('REMOVE_LINES')).toBe('');
    expect(it.get('CAPTION_LANGUAGE')).toBe('Italian');
    expect(it.get('DISCLOSURE')).not.toContain('מודעה');
    expect(it.get('BOT_TOKEN')).toBe('t');
  });
});
