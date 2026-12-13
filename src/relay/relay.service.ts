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
  private readonly log = new Logger(RelayService.name);
  private readonly disclosure: string;

  constructor(
    private readonly links: AmazonLinkService,
    private readonly captions: CaptionService,
    private readonly publisher: PublisherService,
    private readonly seen: SeenStore,
    config: ConfigService,
  ) {
    this.disclosure = config.get<string>('DISCLOSURE') ?? '';
  }

  async handle(post: IncomingPost): Promise<'posted' | 'no-links' | 'duplicate'> {
    const converted = await this.links.convertAll([post.text, ...post.extraUrls].join('\n'));
    if (converted.length === 0) return 'no-links';

    const fresh = converted.filter((c) => !this.seen.isSeen(`${c.domain}:${c.asin}`));
    if (fresh.length === 0) {
      this.log.debug(`Duplicate from ${post.source}: ${converted.map((c) => c.asin).join(', ')}`);
      return 'duplicate';
    }

    const [caption, photo] = await Promise.all([
      this.captions.write(post.text),
      post.getPhoto?.().catch(() => undefined),
    ]);

    await this.publisher.publish({
      caption,
      photo,
      disclosure: this.disclosure,
      links: fresh.map((c, i) => ({
        label: fresh.length > 1 ? `לרכישה באמזון (${i + 1})` : 'לרכישה באמזון',
        url: c.affiliate,
      })),
    });

    for (const c of fresh) await this.seen.mark(`${c.domain}:${c.asin}`);
    this.log.log(`Posted ${fresh.map((c) => `${c.domain}/${c.asin}`).join(', ')} (from ${post.source})`);
    return 'posted';
  }
}
