import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Short-link hosts that redirect to an Amazon product page. */
const SHORT_HOSTS = ['link.amazon', 'amzn.to', 'amzn.eu', 'amzn.asia', 'a.co', 'amzlink.to'];

/** Deal sites whose posts link to their own page, which holds the store links. */
const DEAL_PAGE_HOSTS = ['buywithus.org'];

/** Finds http(s) URLs in free text. */
const URL_RE = /https?:\/\/[^\s<>()"']+/gi;

/** ASIN as it appears in Amazon product paths. */
const ASIN_RE = /\/(?:dp|gp\/product|gp\/aw\/d|exec\/obidos\/ASIN|o\/ASIN)\/([A-Z0-9]{10})(?=[/?#]|$)/i;

export interface ConvertedLink {
  original: string;
  affiliate: string;
  domain: string; // e.g. amazon.de
  asin: string;
}

@Injectable()
export class AmazonLinkService {
  private readonly log = new Logger(AmazonLinkService.name);
  private readonly tags: Map<string, string>;

  constructor(config: ConfigService) {
    this.tags = AmazonLinkService.parseTags(config.get<string>('AMAZON_TAGS') ?? '');
  }

  static parseTags(raw: string): Map<string, string> {
    const map = new Map<string, string>();
    for (const part of raw.split(',')) {
      const [domain, tag] = part.split('=').map((s) => s?.trim());
      if (domain && tag) map.set(domain.toLowerCase().replace(/^www\./, ''), tag);
    }
    return map;
  }

  /** All URLs in a message (deduplicated, trailing punctuation removed). */
  extractUrls(text: string): string[] {
    const found = (text.match(URL_RE) ?? []).map((u) => u.replace(/[.,;:!?)\]]+$/, ''));
    return [...new Set(found)];
  }

  isShortLink(url: string): boolean {
    const host = this.host(url);
    return !!host && SHORT_HOSTS.includes(host);
  }

  /** A single deal's page, e.g. https://www.buywithus.org/104415/ (not the site's other pages). */
  isDealPage(url: string): boolean {
    const host = this.host(url);
    return !!host && DEAL_PAGE_HOSTS.includes(host) && /^\/\d+\/?$/.test(new URL(url).pathname);
  }

  /** The Amazon links (full or short) on a deal page, in page order. */
  async dealPageLinks(url: string): Promise<string[]> {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    const hrefs = [...html.matchAll(/\bhref\s*=\s*["'](https?:\/\/[^"']+)["']/gi)].map((m) =>
      m[1].replace(/&(?:amp|#0*38);/gi, '&'),
    );
    return [...new Set(hrefs)].filter((u) => this.isShortLink(u) || (this.amazonDomain(u) && this.asin(u)));
  }

  /** Returns the store domain (amazon.com, amazon.co.uk, ...) or null if not Amazon. */
  amazonDomain(url: string): string | null {
    const host = this.host(url);
    if (!host) return null;
    const m = host.match(/(?:^|\.)(amazon\.[a-z.]+)$/);
    return m ? m[1] : null;
  }

  /** Follows redirects of a short link and returns the final URL. */
  async expand(url: string): Promise<string> {
    let current = url;
    for (let i = 0; i < 5; i++) {
      const res = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(8000),
      });
      const next = res.headers.get('location');
      if (res.status < 300 || res.status >= 400 || !next) return current;
      current = new URL(next, current).toString();
    }
    return current;
  }

  /**
   * Builds a clean affiliate link: https://www.<domain>/dp/<ASIN>?tag=<tag>
   * Returns null when the URL is not an Amazon product page or the store has no tag.
   */
  toAffiliate(url: string): ConvertedLink | null {
    const domain = this.amazonDomain(url);
    if (!domain) return null;
    const tag = this.tags.get(domain);
    if (!tag) {
      this.log.debug(`No tag for ${domain}, skipping ${url}`);
      return null;
    }
    const asin = this.asin(url);
    if (!asin) return null;
    return {
      original: url,
      affiliate: `https://www.${domain}/dp/${asin}?tag=${encodeURIComponent(tag)}`,
      domain,
      asin,
    };
  }

  /** Expands (if needed) and converts every Amazon link in the text, one per product. */
  async convertAll(text: string): Promise<ConvertedLink[]> {
    const urls: string[] = [];
    for (const url of this.extractUrls(text)) {
      if (!this.isDealPage(url)) {
        urls.push(url);
        continue;
      }
      try {
        urls.push(...(await this.dealPageLinks(url)));
      } catch (e) {
        this.log.warn(`Could not read ${url}: ${(e as Error).message}`);
      }
    }

    const out: ConvertedLink[] = [];
    for (const raw of new Set(urls)) {
      let url = raw;
      if (this.isShortLink(raw)) {
        try {
          url = await this.expand(raw);
        } catch (e) {
          this.log.warn(`Could not expand ${raw}: ${(e as Error).message}`);
          continue;
        }
      }
      const converted = this.toAffiliate(url);
      if (!converted) continue;
      const repeated = out.some((c) => c.domain === converted.domain && c.asin === converted.asin);
      if (!repeated) out.push({ ...converted, original: raw });
    }
    return out;
  }

  asin(url: string): string | null {
    try {
      const m = new URL(url).pathname.match(ASIN_RE);
      return m ? m[1].toUpperCase() : null;
    } catch {
      return null;
    }
  }

  private host(url: string): string | null {
    try {
      return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      return null;
    }
  }
}
