import { ConfigService } from '@nestjs/config';
import { CaptionService } from './caption.service';

const write = (text: string, REMOVE_LINES?: string) =>
  new CaptionService(new ConfigService({ REMOVE_LINES })).write(text);

describe('CaptionService REMOVE_LINES', () => {
  const post = 'Bottle 50% off\nOnly $9.99\n\nBest  Deals HERE! ⏬\nhttps://t.me/+abc\n\nHidden brands - here!\nCoupon ABC123';

  it('drops only the lines containing a phrase, ignoring case and extra spaces', async () => {
    expect(await write(post, ' best deals here | hidden brands ')).toBe('Bottle 50% off\nOnly $9.99\n\nCoupon ABC123');
  });

  it('keeps every line when the setting is missing, empty or only separators', async () => {
    const all = await write(post);
    expect(all).toContain('Best  Deals HERE!');
    expect(await write(post, '')).toBe(all);
    expect(await write(post, ' | |')).toBe(all);
  });

  it('treats phrases as plain text, not patterns', async () => {
    expect(await write('Price $5 (new)\nabc', '.*')).toBe('Price $5 (new)\nabc');
    expect(await write('Price $5 (new)\nabc', '$5 (')).toBe('abc');
  });

  it('leaves an empty caption when the post is only an ad', async () => {
    expect(await write('Best deals here', 'best deals')).toBe('');
  });
});
