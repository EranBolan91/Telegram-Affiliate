import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';

const URL_RE = /https?:\/\/[^\s<>()"']+/gi;

/**
 * Writes the post text. With an API key it asks the model for an original,
 * short caption (so you are not copying the source channel's wording);
 * otherwise it falls back to the source text with its links removed.
 */
@Injectable()
export class CaptionService {
  private readonly log = new Logger(CaptionService.name);
  private readonly client?: Anthropic;
  private readonly model: string;
  private readonly language: string;

  constructor(config: ConfigService) {
    const key = config.get<string>('ANTHROPIC_API_KEY');
    if (key) this.client = new Anthropic({ apiKey: key });
    this.model = config.get<string>('AI_MODEL') || 'claude-haiku-5-5';
    this.language = config.get<string>('CAPTION_LANGUAGE') || 'Hebrew';
  }

  static stripLinks(text: string): string {
    return text.replace(URL_RE, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  async write(sourceText: string): Promise<string> {
    const clean = CaptionService.stripLinks(sourceText);
    if (!this.client) return clean;
    try {
      const res = await this.client.messages.create({
        model: this.model,
        max_tokens: 400,
        system:
          `You write short Telegram deal posts in ${this.language}. ` +
          'Rewrite the deal in your own words: one catchy first line, 2-4 short lines with the key facts ' +
          '(product, price, discount, coupon code if any), at most 2 emojis. ' +
          'Keep every number, price and coupon code exactly as given; never invent details. ' +
          'No links, no hashtags, no preamble - output only the post text.',
        messages: [{ role: 'user', content: clean || '(no text, product link only)' }],
      });
      const text = res.content
        .map((b) => (b.type === 'text' ? b.text : ''))
        .join('')
        .trim();
      return text || clean;
    } catch (e) {
      this.log.warn(`AI caption failed, using source text: ${(e as Error).message}`);
      return clean;
    }
  }
}
