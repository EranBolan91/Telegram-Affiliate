import { ConfigService } from '@nestjs/config';
import { PublisherService, TelegramError } from './publisher.service';

type Reply = { status?: number; body: unknown } | Error;

class TestPublisher extends PublisherService {
  sleeps: number[] = [];
  protected sleep(ms: number) {
    this.sleeps.push(ms);
    return Promise.resolve();
  }
}

function setup(replies: Reply[], extra: Record<string, string> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
    calls.push({ url: String(url), init: init! });
    const r = replies.shift() ?? { body: { ok: true } };
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  });
  const config = new ConfigService({
    BOT_TOKEN: 'T',
    TARGET_CHAT: '@me',
    DRY_RUN: 'false',
    POST_INTERVAL_MS: '0',
    ...extra,
  });
  return { pub: new TestPublisher(config), calls };
}

const post = { caption: 'Deal', links: [{ label: 'Buy', url: 'https://amazon.com/dp/X' }] };

afterEach(() => jest.restoreAllMocks());

describe('PublisherService', () => {
  it('waits as long as Telegram asks on 429, then sends', async () => {
    const { pub, calls } = setup([
      { status: 429, body: { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 7 } } },
    ]);
    await pub.publish(post);
    expect(calls).toHaveLength(2);
    expect(pub.sleeps).toEqual([7000]);
  });

  it('retries network and 5xx errors with backoff', async () => {
    const { pub, calls } = setup([new Error('ECONNRESET'), { status: 502, body: { ok: false } }]);
    await pub.publish(post);
    expect(calls).toHaveLength(3);
    expect(pub.sleeps).toEqual([1000, 2000]);
  });

  it('gives up after 5 attempts', async () => {
    const { pub, calls } = setup(Array.from({ length: 6 }, () => new Error('down')));
    await expect(pub.publish(post)).rejects.toThrow('down');
    expect(calls).toHaveLength(5);
  });

  it('does not retry a bad request', async () => {
    const { pub, calls } = setup([{ status: 400, body: { ok: false, error_code: 400, description: 'chat not found' } }]);
    await expect(pub.publish(post)).rejects.toBeInstanceOf(TelegramError);
    expect(calls).toHaveLength(1);
  });

  it('falls back to a text post when the photo is rejected', async () => {
    const { pub, calls } = setup([
      { status: 400, body: { ok: false, error_code: 400, description: 'IMAGE_PROCESS_FAILED' } },
    ]);
    await pub.publish({ ...post, photo: Buffer.from('x') });
    expect(calls.map((c) => c.url.split('/').pop())).toEqual(['sendPhoto', 'sendMessage']);
  });

  it('sends posts one at a time, spaced by POST_INTERVAL_MS', async () => {
    const { pub, calls } = setup([], { POST_INTERVAL_MS: '3000' });
    await Promise.all([pub.publish(post), pub.publish(post), pub.publish(post)]);
    expect(calls).toHaveLength(3);
    expect(pub.sleeps).toHaveLength(2);
    for (const ms of pub.sleeps) expect(ms).toBeGreaterThan(2500);
  });

  it('refuses to start without a token when posting for real', () => {
    expect(() => new PublisherService(new ConfigService({ DRY_RUN: 'false' }))).toThrow('BOT_TOKEN');
  });
});
