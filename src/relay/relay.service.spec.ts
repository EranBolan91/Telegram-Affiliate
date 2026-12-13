import { ConfigService } from '@nestjs/config';
import { AmazonLinkService } from '../amazon/amazon-link.service';
import { CaptionService } from '../content/caption.service';
import { PublisherService, OutgoingPost } from '../telegram/publisher.service';
import { SeenStore } from '../store/seen.store';
import { RelayService } from './relay.service';

function setup() {
  const config = new ConfigService({ AMAZON_TAGS: 'amazon.com=me-20', DISCLOSURE: '#ad' });
  const links = new AmazonLinkService(config);
  const captions = new CaptionService(config); // no API key -> strips links
  const published: OutgoingPost[] = [];
  const publisher = { publish: async (p: OutgoingPost) => void published.push(p) } as PublisherService;
  const seen = new SeenStore();
  jest.spyOn(seen, 'mark').mockImplementation(async (k: string) => {
    (seen as unknown as { seen: Map<string, number> }).seen.set(k, Date.now());
  });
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
