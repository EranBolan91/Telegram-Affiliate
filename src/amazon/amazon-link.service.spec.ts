import { ConfigService } from '@nestjs/config';
import { AmazonLinkService } from './amazon-link.service';

const svc = new AmazonLinkService(
  new ConfigService({ AMAZON_TAGS: 'amazon.com=me-20, amazon.de=me-21' }),
);

describe('AmazonLinkService', () => {
  it('extracts urls and trims trailing punctuation', () => {
    expect(svc.extractUrls('Deal! https://amzn.to/3abc, also (https://www.amazon.com/dp/B0ABCDEF12).')).toEqual([
      'https://amzn.to/3abc',
      'https://www.amazon.com/dp/B0ABCDEF12',
    ]);
  });

  it('detects store domains including subdomains', () => {
    expect(svc.amazonDomain('https://smile.amazon.co.uk/dp/B0ABCDEF12')).toBe('amazon.co.uk');
    expect(svc.amazonDomain('https://www.amazon.de/x')).toBe('amazon.de');
    expect(svc.amazonDomain('https://notamazon.com/x')).toBeNull();
    expect(svc.amazonDomain('https://example.com')).toBeNull();
  });

  it('recognises short links', () => {
    expect(svc.isShortLink('https://amzn.to/3xyz')).toBe(true);
    expect(svc.isShortLink('https://a.co/d/abc')).toBe(true);
    expect(svc.isShortLink('https://link.amazon/B012UwUcL')).toBe(true);
    expect(svc.isShortLink('https://www.amazon.com/dp/B0ABCDEF12')).toBe(false);
  });

  it('extracts ASIN from different path styles', () => {
    expect(svc.asin('https://www.amazon.com/Some-Name/dp/B0ABCDEF12/ref=sr_1_1?x=1')).toBe('B0ABCDEF12');
    expect(svc.asin('https://www.amazon.com/gp/product/B0ABCDEF12?psc=1')).toBe('B0ABCDEF12');
    expect(svc.asin('https://www.amazon.com/gp/aw/d/B0ABCDEF12')).toBe('B0ABCDEF12');
    expect(svc.asin('https://www.amazon.com/s?k=headphones')).toBeNull();
  });

  it('replaces someone else\'s tag with ours and cleans tracking params', () => {
    const r = svc.toAffiliate('https://www.amazon.com/Thing/dp/B0ABCDEF12?tag=other-20&linkCode=xyz&th=1');
    expect(r?.affiliate).toBe('https://www.amazon.com/dp/B0ABCDEF12?tag=me-20');
  });

  it('uses the tag for the matching store', () => {
    expect(svc.toAffiliate('https://www.amazon.de/dp/B0ABCDEF12')?.affiliate).toBe(
      'https://www.amazon.de/dp/B0ABCDEF12?tag=me-21',
    );
  });

  it('skips stores without a tag', () => {
    expect(svc.toAffiliate('https://www.amazon.fr/dp/B0ABCDEF12')).toBeNull();
  });

  it('convertAll expands short links', async () => {
    const spy = jest.spyOn(svc, 'expand').mockResolvedValue('https://www.amazon.com/dp/B0ZZZZZZZ1?tag=x-20');
    const res = await svc.convertAll('Hot deal https://amzn.to/abc and https://www.amazon.fr/dp/B0ABCDEF12');
    expect(res).toEqual([
      {
        original: 'https://amzn.to/abc',
        affiliate: 'https://www.amazon.com/dp/B0ZZZZZZZ1?tag=me-20',
        domain: 'amazon.com',
        asin: 'B0ZZZZZZZ1',
      },
    ]);
    spy.mockRestore();
  });

  it('convertAll returns a product once even when it is linked twice', async () => {
    const res = await svc.convertAll(
      'https://www.amazon.com/dp/B0ABCDEF12?th=1 https://www.amazon.com/gp/product/B0ABCDEF12 https://www.amazon.de/dp/B0ABCDEF12',
    );
    expect(res.map((c) => c.affiliate)).toEqual([
      'https://www.amazon.com/dp/B0ABCDEF12?tag=me-20',
      'https://www.amazon.de/dp/B0ABCDEF12?tag=me-21',
    ]);
  });
});
