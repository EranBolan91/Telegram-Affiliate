import { ConfigService } from '@nestjs/config';
import { AmazonLinkService } from '../amazon/amazon-link.service';
import { CaptionService } from '../content/caption.service';
import { PublisherService, OutgoingPost } from '../telegram/publisher.service';
import { SeenStore } from '../store/seen.store';
import { RelayService } from './relay.service';

import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

function setup(publish?: (p: OutgoingPost) => Promise<void>) {
  process.env.SEEN_FILE = join(mkdtempSync(join(tmpdir(), 'seen-')), 'seen.json');
  const config = new ConfigService({ AMAZON_TAGS: 'amazon.com=me-20', DISCLOSURE: '#ad' });
  const links = new AmazonLinkService(config);
  const captions = new CaptionService(config); // no API key -> strips links
  const published: OutgoingPost[] = [];
  const publisher = {
    publish: publish ?? (async (p: OutgoingPost) => void published.push(p)),
  } as PublisherService;
  const seen = new SeenStore();
  return { relay: new RelayService(links, captions, publisher, seen, config), published };
}

describe('RelayService', () => {
  it('ignores posts without Amazon links', async () => {
    const { relay, published } = setup();
    expect(await relay.handle({ source: 'x', text: 'hello https://example.com', extraUrls: [] })).toBe('no-links');
    expect(published).toHaveLength(0);
  });

  it('posts converted link once, with disclosure, and skips the duplicate', async () => {
    const { relay, published } = setup();
    const post = {
      source: '@deals',
      text: 'Headphones 50% off!\nhttps://www.amazon.com/dp/B0ABCDEF12?tag=other-20',
      extraUrls: [],
    };
    expect(await relay.handle(post)).toBe('posted');
    expect(await relay.handle({ ...post, source: '@other' })).toBe('duplicate');
    expect(published).toHaveLength(1);
    expect(published[0].caption).toBe('Headphones 50% off!');
    expect(published[0].links[0].url).toBe('https://www.amazon.com/dp/B0ABCDEF12?tag=me-20');
    expect(published[0].disclosure).toBe('#ad');
  });

  it('posts once when the same deal arrives from two channels at the same moment', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const published: OutgoingPost[] = [];
    const { relay } = setup(async (p) => {
      await gate; // first publish is still in flight when the second copy arrives
      published.push(p);
    });
    const post = { source: '@a', text: 'https://www.amazon.com/dp/B0ABCDEF12', extraUrls: [] };
    const first = relay.handle(post);
    const second = relay.handle({ ...post, source: '@b' });
    release();
    expect(await Promise.all([first, second])).toEqual(['posted', 'duplicate']);
    expect(published).toHaveLength(1);
  });

  it('lets a later copy through when publishing failed', async () => {
    let fail = true;
    const published: OutgoingPost[] = [];
    const { relay } = setup(async (p) => {
      if (fail) throw new Error('telegram down');
      published.push(p);
    });
    const post = { source: '@a', text: 'https://www.amazon.com/dp/B0ABCDEF12', extraUrls: [] };
    await expect(relay.handle(post)).rejects.toThrow('telegram down');
    fail = false;
    expect(await relay.handle(post)).toBe('posted');
    expect(published).toHaveLength(1);
  });

  it('lists a product once when it appears both in the text and on a button', async () => {
    const { relay, published } = setup();
    const url = 'https://www.amazon.com/dp/B0ABCDEF12';
    await relay.handle({ source: 'x', text: `Deal ${url}?ref=x`, extraUrls: [url] });
    expect(published[0].links).toHaveLength(1);
  });

  it('finds links hidden behind buttons', async () => {
    const { relay, published } = setup();
    await relay.handle({ source: 'x', text: 'Deal', extraUrls: ['https://www.amazon.com/dp/B0ZZZZZZZ9'] });
    expect(published[0].links[0].url).toContain('B0ZZZZZZZ9');
  });
});

describe('PublisherService.render', () => {
  it('escapes HTML and keeps links within the caption limit', () => {
    const html = PublisherService.render(
      { caption: '<b>' + 'x'.repeat(2000), links: [{ label: 'Buy', url: 'https://a.com/?a=1&b=2' }], disclosure: '#ad' },
      1024,
    );
    expect(html).toContain('&lt;b&gt;');
    expect(html).toContain('href="https://a.com/?a=1&amp;b=2"');
    expect(html.replace(/<[^>]+>/g, '').length).toBeLessThanOrEqual(1024 + 20);
    expect(html.endsWith('<i>#ad</i>')).toBe(true);
  });
});
