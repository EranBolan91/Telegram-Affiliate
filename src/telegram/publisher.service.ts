import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface OutgoingPost {
  caption: string; // plain text, links are added below it
  links: { label: string; url: string }[];
  disclosure?: string;
  /** Shown above the caption, for countries where the ad label must come first. */
  adLabel?: string;
  photo?: Buffer;
}

const CAPTION_LIMIT = 1024; // Telegram limit for photo captions
const MESSAGE_LIMIT = 4096;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_BACKOFF_MS = 60_000;

/** A failed send; `retryable` is false for errors that will not go away (bad chat id, bad HTML...). */
class SendError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly retryAfterMs?: number,
    readonly status?: number,
  ) {
    super(message);
  }
}

/**
 * Posts into your group/channel through the Bot API.
 *
 * Posts go through a queue: one at a time, at least POST_INTERVAL_MS apart
 * (Telegram allows bots about 20 messages a minute in a group). On 429 it waits
 * the `retry_after` Telegram asks for; network errors and 5xx are retried with
 * exponential backoff up to PUBLISH_MAX_ATTEMPTS. `publish` resolves once the
 * post is sent and rejects if it finally fails.
 */
@Injectable()
export class PublisherService {
  private readonly log: Logger;
  private readonly api: string;
  private readonly chat: string;
  private readonly dryRun: boolean;
  private readonly intervalMs: number;
  private readonly maxAttempts: number;
  private queue: Promise<unknown> = Promise.resolve();
  private lastSendAt = -Infinity;

  /** Replaceable in tests. */
  now = () => Date.now();
  sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  constructor(config: ConfigService) {
    const group = config.get<string>('GROUP_NAME');
    this.log = new Logger(group ? `${PublisherService.name} ${group}` : PublisherService.name);
    this.api = `https://api.telegram.org/bot${config.get<string>('BOT_TOKEN') ?? ''}`;
    this.chat = config.get<string>('TARGET_CHAT') ?? '';
    this.dryRun = (config.get<string>('DRY_RUN') ?? 'true').toLowerCase() === 'true';
    this.intervalMs = Number(config.get<string>('POST_INTERVAL_MS') ?? 3000);
    this.maxAttempts = Math.max(1, Number(config.get<string>('PUBLISH_MAX_ATTEMPTS') ?? 5));
    if (!this.dryRun && (!config.get<string>('BOT_TOKEN') || !this.chat)) {
      throw new Error('BOT_TOKEN and TARGET_CHAT are required when DRY_RUN=false.');
    }
  }

  static escape(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /** Builds the HTML body; trims the caption so the label, links and disclosure always fit. */
  static render(post: OutgoingPost, limit: number): string {
    const tail = [
      ...post.links.map((l) => `👉 <a href="${PublisherService.escape(l.url)}">${PublisherService.escape(l.label)}</a>`),
      post.disclosure ? `\n<i>${PublisherService.escape(post.disclosure)}</i>` : '',
    ]
      .filter(Boolean)
      .join('\n');

    // Visible-length budget (Telegram counts the text without HTML tags).
    const tailVisible = tail.replace(/<[^>]+>/g, '').length;
    const labelVisible = post.adLabel ? post.adLabel.length + 2 : 0;
    const budget = Math.max(0, limit - tailVisible - labelVisible - 4);
    let caption = post.caption;
    if (caption.length > budget) caption = caption.slice(0, Math.max(0, budget - 1)).trimEnd() + '…';

    const label = post.adLabel ? `<b>${PublisherService.escape(post.adLabel)}</b>` : '';
    return [label, PublisherService.escape(caption), tail].filter(Boolean).join('\n\n');
  }

  publish(post: OutgoingPost): Promise<void> {
    const withPhoto = !!post.photo;
    const html = PublisherService.render(post, withPhoto ? CAPTION_LIMIT : MESSAGE_LIMIT);

    if (this.dryRun) {
      this.log.log(`[DRY_RUN] would post${withPhoto ? ' with photo' : ''}:\n${html}`);
      return Promise.resolve();
    }

    const job = this.queue.then(() => this.sendPost(post, html));
    this.queue = job.catch(() => undefined); // one failed post must not stop the queue
    return job;
  }

  /** A photo Telegram rejects should not lose the deal: it is posted as text instead. */
  private async sendPost(post: OutgoingPost, html: string): Promise<void> {
    try {
      await this.sendWithRetry(html, post.photo);
    } catch (e) {
      if (!post.photo || !(e instanceof SendError) || e.status !== 400) throw e;
      this.log.warn(`Photo rejected (${e.message}), posting as text`);
      await this.sendWithRetry(PublisherService.render(post, MESSAGE_LIMIT));
    }
  }

  private async sendWithRetry(html: string, photo?: Buffer): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      const wait = this.lastSendAt + this.intervalMs - this.now();
      if (wait > 0) await this.sleep(wait);
      this.lastSendAt = this.now();

      try {
        await this.send(html, photo);
        return;
      } catch (e) {
        const err = e instanceof SendError ? e : new SendError((e as Error).message, true); // network error / timeout
        if (!err.retryable || attempt >= this.maxAttempts) throw err;
        const delay = err.retryAfterMs ?? Math.min(MAX_BACKOFF_MS, 1000 * 2 ** (attempt - 1));
        this.log.warn(`Publish failed (${err.message}), attempt ${attempt}/${this.maxAttempts}, retrying in ${delay} ms`);
        await this.sleep(delay);
      }
    }
  }

  private async send(html: string, photo?: Buffer): Promise<void> {
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    let res: Response;
    if (photo) {
      const form = new FormData();
      form.append('chat_id', this.chat);
      form.append('caption', html);
      form.append('parse_mode', 'HTML');
      form.append('photo', new Blob([new Uint8Array(photo)], { type: 'image/jpeg' }), 'photo.jpg');
      res = await fetch(`${this.api}/sendPhoto`, { method: 'POST', body: form, signal });
    } else {
      res = await fetch(`${this.api}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: this.chat, text: html, parse_mode: 'HTML' }),
        signal,
      });
    }

    const body = (await res.json().catch(() => undefined)) as
      | { ok: boolean; description?: string; parameters?: { retry_after?: number } }
      | undefined;
    if (body?.ok) return;

    const message = `Telegram error: ${body?.description ?? `HTTP ${res.status}`}`;
    const retryAfter = body?.parameters?.retry_after;
    if (res.status === 429) throw new SendError(message, true, retryAfter ? retryAfter * 1000 : undefined);
    throw new SendError(message, res.status >= 500, undefined, res.status);
  }
}
