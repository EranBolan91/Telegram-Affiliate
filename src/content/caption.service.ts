import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import { captionProblem } from './caption-check';

const URL_RE = /https?:\/\/[^\s<>()"']+/gi;

/**
 * Writes the post text. With an API key it asks the model for an original,
 * short caption (so you are not copying the source channel's wording);
 * otherwise it falls back to the source text with its links removed.
 *
 * AI_BASE_URL points it at a local model instead (Ollama speaks the same API).
 * A caption that changes a price or coupon is discarded for the source text.
 */
@Injectable()
export class CaptionService {
  private readonly log = new Logger(CaptionService.name);
  private readonly client?: Anthropic;
  private readonly local: boolean;
  private readonly model: string;
  private readonly language: string;
  private readonly removeLines: string[];

  constructor(config: ConfigService) {
    const key = config.get<string>('ANTHROPIC_API_KEY');
    const baseURL = config.get<string>('AI_BASE_URL')?.trim();
    const timeout = Number(config.get<string>('AI_TIMEOUT_MS')) || 60_000;
    this.local = !!baseURL;
    // Never send the real key to a custom address; a local model does not check it.
    if (baseURL) this.client = new Anthropic({ apiKey: 'local', authToken: null, baseURL, timeout, maxRetries: 0 });
    else if (key) this.client = new Anthropic({ apiKey: key, timeout });
    this.model = config.get<string>('AI_MODEL') || 'claude-haiku-5-5';
    this.language = config.get<string>('CAPTION_LANGUAGE') || 'Hebrew';
    this.removeLines = CaptionService.parsePhrases(config.get<string>('REMOVE_LINES') ?? '');
  }

  /** REMOVE_LINES: phrases separated by |. */
  static parsePhrases(raw: string): string[] {
    return raw.split('|').map(CaptionService.normalize).filter(Boolean);
  }

  /** Drops every line containing one of the phrases (the source channel's own ads). */
  static dropLines(text: string, phrases: string[]): string {
    if (phrases.length === 0) return text;
    return text
      .split('\n')
      .filter((line) => !phrases.some((p) => CaptionService.normalize(line).includes(p)))
      .join('\n');
  }

  private static normalize(s: string): string {
    return s.replace(/\s+/g, ' ').trim().toLowerCase();
  }

  static stripLinks(text: string): string {
    return text.replace(URL_RE, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  async write(sourceText: string): Promise<string> {
    const clean = CaptionService.stripLinks(CaptionService.dropLines(sourceText, this.removeLines));
    if (!this.client || !clean) return clean;
    try {
      const res = await this.client.messages.create({
        model: this.model,
        max_tokens: 400,
        // Local reasoning models would spend the whole budget on thinking.
        // A low temperature keeps small models from misspelling words.
        ...(this.local ? { thinking: { type: 'disabled' as const }, temperature: 0.1 } : {}),
        system:
          `You write short Telegram deal posts in ${this.language}. ` +
          'Rewrite the deal in your own words: one catchy first line, 2-4 short lines with the key facts ' +
          '(product, price, discount, coupon code if any), at most 2 emojis. ' +
          'Keep every number, price and coupon code exactly as given, including prices in both currencies and any ' +
          'minimum order for free shipping; never invent details or strengthen claims. ' +
          'Use simple, correctly spelled everyday words, and take product and feature words from the source. ' +
          'Sound factual and friendly, without hype such as "crazy price". ' +
          'No links, no hashtags, no preamble - output only the post text.',
        messages: [{ role: 'user', content: clean }],
      });
      const text = res.content
        .map((b) => (b.type === 'text' ? b.text : ''))
        .join('')
        .trim();
      const problem = res.stop_reason === 'max_tokens' ? 'cut off' : captionProblem(clean, text);
      if (!problem) return text;
      this.log.warn(`AI caption rejected (${problem}), using source text`);
      return clean;
    } catch (e) {
      this.log.warn(`AI caption failed, using source text: ${(e as Error).message}`);
      return clean;
    }
  }
}
