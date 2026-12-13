import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface OutgoingPost {
  caption: string; // plain text, links are added below it
  links: { label: string; url: string }[];
  disclosure?: string;
  photo?: Buffer;
}

const CAPTION_LIMIT = 1024; // Telegram limit for photo captions
const MESSAGE_LIMIT = 4096;

/** Posts into your group/channel through the Bot API. */
@Injectable()
export class PublisherService {
  private readonly log = new Logger(PublisherService.name);
  private readonly api: string;
  private readonly chat: string;
  private readonly dryRun: boolean;

  constructor(config: ConfigService) {
    this.api = `https://api.telegram.org/bot${config.get<string>('BOT_TOKEN') ?? ''}`;
    this.chat = config.get<string>('TARGET_CHAT') ?? '';
    this.dryRun = (config.get<string>('DRY_RUN') ?? 'true').toLowerCase() === 'true';
  }

  static escape(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /** Builds the HTML body; trims the caption so the links and disclosure always fit. */
  static render(post: OutgoingPost, limit: number): string {
    const tail = [
      ...post.links.map((l) => `👉 <a href="${PublisherService.escape(l.url)}">${PublisherService.escape(l.label)}</a>`),
      post.disclosure ? `\n<i>${PublisherService.escape(post.disclosure)}</i>` : '',
    ]
      .filter(Boolean)
      .join('\n');
    // Visible-length budget (Telegram counts the text without HTML tags).
    const tailVisible = tail.replace(/<[^>]+>/g, '').length;
    const budget = Math.max(0, limit - tailVisible - 4);
    let caption = post.caption;
    if (caption.length > budget) caption = caption.slice(0, Math.max(0, budget - 1)).trimEnd() + '…';
    return [PublisherService.escape(caption), tail].filter(Boolean).join('\n\n');
  }

  async publish(post: OutgoingPost): Promise<void> {
    const withPhoto = !!post.photo;
    const html = PublisherService.render(post, withPhoto ? CAPTION_LIMIT : MESSAGE_LIMIT);

    if (this.dryRun) {
      this.log.log(`[DRY_RUN] would post${withPhoto ? ' with photo' : ''}:\n${html}`);
      return;
    }

    let res: Response;
    if (post.photo) {
      const form = new FormData();
      form.append('chat_id', this.chat);
      form.append('caption', html);
      form.append('parse_mode', 'HTML');
      form.append('photo', new Blob([new Uint8Array(post.photo)], { type: 'image/jpeg' }), 'photo.jpg');
      res = await fetch(`${this.api}/sendPhoto`, { method: 'POST', body: form });
    } else {
      res = await fetch(`${this.api}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: this.chat, text: html, parse_mode: 'HTML' }),
      });
    }
    const body = (await res.json()) as { ok: boolean; description?: string };
    if (!body.ok) throw new Error(`Telegram error: ${body.description}`);
  }
}
