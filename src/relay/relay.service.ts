import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AmazonLinkService } from '../amazon/amazon-link.service';
import { CaptionService } from '../content/caption.service';
import { PublisherService } from '../telegram/publisher.service';
import { SeenStore } from '../store/seen.store';

export interface IncomingPost {
  source: string;
  text: string;
  /** Links hidden behind text or buttons, which are not part of `text`. */
  extraUrls: string[];
  /** Lazily downloads the post's photo only if we decide to repost. */
  getPhoto?: () => Promise<Buffer | undefined>;
}

/** The pipeline: find Amazon links -> convert -> dedupe -> caption -> publish. */
@Injectable()
export class RelayService {
  private readonly log: Logger;
  private readonly disclosure: string;
  private readonly adLabel: string;
  private readonly buyLabel: string;
  /** Products being captioned/published right now (store:ASIN). */
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly links: AmazonLinkService,
    private readonly captions: CaptionService,
    private readonly publisher: PublisherService,
    private readonly seen: SeenStore,
    config: ConfigService,
  ) {
    const group = config.get<string>('GROUP_NAME');
    this.log = new Logger(group ? `${RelayService.name} ${group}` : RelayService.name);
    this.disclosure = config.get<string>('DISCLOSURE') ?? '';
    this.adLabel = config.get<string>('AD_LABEL') ?? '';
    this.buyLabel = config.get<string>('BUY_LABEL') || 'לרכישה באמזון';
  }

  async handle(post: IncomingPost): Promise<'posted' | 'no-links' | 'duplicate'> {
    const converted = await this.links.convertAll([post.text, ...post.extraUrls].join('\n'));
    if (converted.length === 0) return 'no-links';

    // Check and reserve with no `await` in between: the same deal often arrives
    // from several channels within seconds, and only one copy may get through.
    const key = (c: { domain: string; asin: string }) => `${c.domain}:${c.asin}`;
    const fresh = converted.filter((c) => !this.seen.isSeen(key(c)) && !this.inFlight.has(key(c)));
    if (fresh.length === 0) {
      this.log.debug(`Duplicate from ${post.source}: ${converted.map((c) => c.asin).join(', ')}`);
      return 'duplicate';
    }
    for (const c of fresh) this.inFlight.add(key(c));

    try {
      const [caption, photo] = await Promise.all([
        this.captions.write(post.text),
        post.getPhoto?.().catch(() => undefined),
      ]);

      await this.publisher.publish({
        caption,
        photo,
        adLabel: this.adLabel,
        disclosure: this.disclosure,
        links: fresh.map((c, i) => ({
          label: fresh.length > 1 ? `${this.buyLabel} (${i + 1})` : this.buyLabel,
          url: c.affiliate,
        })),
      });

      for (const c of fresh) await this.seen.mark(key(c));
    } finally {
      // On failure the deal is not marked seen, so a later copy can still post it.
      for (const c of fresh) this.inFlight.delete(key(c));
    }

    this.log.log(`Posted ${fresh.map((c) => `${c.domain}/${c.asin}`).join(', ')} (from ${post.source})`);
    return 'posted';
  }
}
