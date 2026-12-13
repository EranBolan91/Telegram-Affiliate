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
const MAX_ATTEMPTS = 5;

interface TelegramResponse {
  ok: boolean;
  error_code?: number;
  description?: string;
  parameters?: { retry_after?: number };
}

/** A Telegram error that won't go away by retrying (bad request, no rights, ...). */
export class TelegramError extends Error {
  constructor(
    readonly code: number | undefined,
    description: string | undefined,
  ) {
    super(`Telegram error ${code ?? ''}: ${description ?? 'unknown'}`.replace('  ', ' '));
  }
}

/**
 * Posts into your group/channel through the Bot API.
 *
 * Posts go out one at a time, at least POST_INTERVAL_MS apart (Telegram allows
 * about 20 messages a minute in one group). A 429 waits as long as Telegram
 * asks; network and 5xx errors are retried with backoff.
 */
@Injectable()
export class PublisherService {
  private readonly log = new Logger(PublisherService.name);
  private readonly api: string;
  private readonly chat: string;
  private readonly dryRun: boolean;
  private readonly intervalMs: number;
  private queue: Promise<unknown> = Promise.resolve();
  private lastSentAt = 0;

  constructor(config: ConfigService) {
    this.intervalMs = Number(config.get<string>('POST_INTERVAL_MS') ?? 3000);
    this.api = `https://api.telegram.org/bot${config.get<string>('BOT_TOKEN') ?? ''}`;
    this.chat = config.get<string>('TARGET_CHAT') ?? '';
    this.dryRun = (config.get<string>('DRY_RUN') ?? 'true').toLowerCase() === 'true';
    if (!this.dryRun && (!config.get<string>('BOT_TOKEN') || !this.chat)) {
      throw new Error('BOT_TOKEN and TARGET_CHAT are required when DRY_RUN=false.');
    }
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

  /** Queues the post; resolves once it was sent (or rejects after the retries ran out). */
  publish(post: OutgoingPost): Promise<void> {
    const run = this.queue.then(() => this.sendNow(post));
    this.queue = run.catch(() => undefined);
    return run;
  }

  protected sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }

  private async sendNow(post: OutgoingPost): Promise<void> {
    const withPhoto = !!post.photo;
    const html = PublisherService.render(post, withPhoto ? CAPTION_LIMIT : MESSAGE_LIMIT);

    if (this.dryRun) {
      this.log.log(`[DRY_RUN] would post${withPhoto ? ' with photo' : ''}:\n${html}`);
      return;
    }

    const wait = this.lastSentAt + this.intervalMs - Date.now();
    if (wait > 0) await this.sleep(wait);

    try {
      await this.withRetry(() => (post.photo ? this.sendPhoto(html, post.photo) : this.sendMessage(html)));
    } catch (e) {
      // A broken or too-large photo shouldn't lose the deal: post it as text.
      if (!(post.photo && e instanceof TelegramError && e.code === 400)) throw e;
      this.log.warn(`Photo rejected (${e.message}), posting as text`);
      const text = PublisherService.render({ ...post, photo: undefined }, MESSAGE_LIMIT);
      await this.withRetry(() => this.sendMessage(text));
    } finally {
      this.lastSentAt = Date.now();
    }
  }

  private async withRetry(send: () => Promise<Response>): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      let delayMs: number;
      try {
        const res = await send();
        const body = (await res.json()) as TelegramResponse;
        if (body.ok) return;
        const err = new TelegramError(body.error_code ?? res.status, body.description);
        if (body.error_code === 429) delayMs = (body.parameters?.retry_after ?? 5) * 1000;
        else if (res.status >= 500) delayMs = 1000 * 2 ** (attempt - 1);
        else throw err;
        if (attempt >= MAX_ATTEMPTS) throw err;
      } catch (e) {
        if (e instanceof TelegramError) throw e;
        if (attempt >= MAX_ATTEMPTS) throw e;
        delayMs = 1000 * 2 ** (attempt - 1); // network error
      }
      this.log.warn(`Telegram send failed (attempt ${attempt}/${MAX_ATTEMPTS}), retrying in ${delayMs / 1000}s`);
      await this.sleep(delayMs);
    }
  }

  private sendPhoto(caption: string, photo: Buffer): Promise<Response> {
    const form = new FormData();
    form.append('chat_id', this.chat);
    form.append('caption', caption);
    form.append('parse_mode', 'HTML');
    form.append('photo', new Blob([new Uint8Array(photo)], { type: 'image/jpeg' }), 'photo.jpg');
    return fetch(`${this.api}/sendPhoto`, { method: 'POST', body: form, signal: AbortSignal.timeout(30_000) });
  }

  private sendMessage(text: string): Promise<Response> {
    return fetch(`${this.api}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: this.chat, text, parse_mode: 'HTML' }),
      signal: AbortSignal.timeout(30_000),
    });
  }
}
