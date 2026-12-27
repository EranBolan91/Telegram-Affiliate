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

  it('recognises deal pages, but not the rest of the deal site', () => {
    expect(svc.isDealPage('https://www.buywithus.org/104415/')).toBe(true);
    expect(svc.isDealPage('https://buywithus.org/104312')).toBe(true);
    expect(svc.isDealPage('https://www.buywithus.org/dealstore/amazon/')).toBe(false);
    expect(svc.isDealPage('https://example.com/104415/')).toBe(false);
  });

  describe('deal pages', () => {
    const page = (body: string, status = 200) =>
      jest.spyOn(global, 'fetch').mockResolvedValue(new Response(body, { status }));
    afterEach(() => jest.restoreAllMocks());

    it('convertAll takes the Amazon product from the page', async () => {
      page(`<a href="https://www.buywithus.org/dealstore/amazon/">store</a>
        <a href="https://www.amazon.com/dp/B0ABCDEF12?th=1&#038;tag=bye08-20">buy</a>
        <a href='https://www.amazon.com/dp/B0ABCDEF12?tag=bye08-20'>buy</a>`);
      const res = await svc.convertAll('Deal https://www.buywithus.org/104415/');
      expect(res.map((c) => c.affiliate)).toEqual(['https://www.amazon.com/dp/B0ABCDEF12?tag=me-20']);
    });

    it('convertAll expands short links found on the page', async () => {
      page('<a href="https://link.amazon/B0i30GMe9">buy</a>');
      jest.spyOn(svc, 'expand').mockResolvedValue('https://www.amazon.com/dp/B0ZZZZZZZ1?tag=x-20');
      const res = await svc.convertAll('https://www.buywithus.org/104098/');
      expect(res.map((c) => c.affiliate)).toEqual(['https://www.amazon.com/dp/B0ZZZZZZZ1?tag=me-20']);
    });

    it('finds nothing on pages for other stores or pages that fail', async () => {
      page('<a href="https://s.click.aliexpress.com/e/_c3YVN1eu">buy</a>');
      expect(await svc.convertAll('https://www.buywithus.org/87956/')).toEqual([]);
      page('<a href="https://www.amazon.com/dp/B0ABCDEF12">buy</a>', 503);
      expect(await svc.convertAll('https://www.buywithus.org/87956/')).toEqual([]);
    });
  });
});
