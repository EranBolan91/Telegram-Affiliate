import { ConfigService } from '@nestjs/config';
import { OutgoingPost, PublisherService } from './publisher.service';

const post: OutgoingPost = { caption: 'Deal', links: [{ label: 'Buy', url: 'https://www.amazon.com/dp/B0ABCDEF12' }] };

function reply(status: number, body: object): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function setup(extra: Record<string, string> = {}) {
  const svc = new PublisherService(
    new ConfigService({ BOT_TOKEN: 't', TARGET_CHAT: '@me', DRY_RUN: 'false', POST_INTERVAL_MS: '3000', ...extra }),
  );
  let clock = 0;
  const sleeps: number[] = [];
  svc.now = () => clock;
  svc.sleep = async (ms: number) => {
    sleeps.push(ms);
    clock += ms;
  };
  const fetchMock = jest.spyOn(global, 'fetch');
  return { svc, sleeps, fetchMock };
}

afterEach(() => jest.restoreAllMocks());

describe('PublisherService queue', () => {
  it('waits retry_after seconds on 429 and then succeeds', async () => {
    const { svc, sleeps, fetchMock } = setup();
    fetchMock
      .mockResolvedValueOnce(reply(429, { ok: false, description: 'Too Many Requests', parameters: { retry_after: 7 } }))
      .mockResolvedValueOnce(reply(200, { ok: true }));
    await svc.publish(post);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleeps).toContain(7000);
  });

  it('retries network errors and 5xx with backoff, then gives up', async () => {
    const { svc, fetchMock } = setup({ PUBLISH_MAX_ATTEMPTS: '3' });
    fetchMock
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(new Response('Bad Gateway', { status: 502 }))
      .mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(svc.publish(post)).rejects.toThrow('fetch failed');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not retry a permanent error such as 400', async () => {
    const { svc, fetchMock } = setup();
    fetchMock.mockResolvedValueOnce(reply(400, { ok: false, description: 'Bad Request: chat not found' }));
    await expect(svc.publish(post)).rejects.toThrow('chat not found');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('posts the deal as text when Telegram rejects the photo', async () => {
    const { svc, fetchMock } = setup();
    fetchMock
      .mockResolvedValueOnce(reply(400, { ok: false, description: 'Bad Request: IMAGE_PROCESS_FAILED' }))
      .mockResolvedValueOnce(reply(200, { ok: true }));
    await svc.publish({ ...post, photo: Buffer.from('x') });
    expect(fetchMock.mock.calls.map(([url]) => String(url).split('/').pop())).toEqual(['sendPhoto', 'sendMessage']);
  });

  it('refuses to start live without a bot token or target chat', () => {
    expect(() => setup({ TARGET_CHAT: '' })).toThrow('TARGET_CHAT');
    expect(() => setup({ BOT_TOKEN: '' })).toThrow('BOT_TOKEN');
    expect(() => setup({ TARGET_CHAT: '', DRY_RUN: 'true' })).not.toThrow();
  });

  it('sends one post at a time, spaced by POST_INTERVAL_MS, and survives a failed post', async () => {
    const { svc, sleeps, fetchMock } = setup();
    let active = 0;
    let maxActive = 0;
    fetchMock.mockImplementation(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setImmediate(r));
      active--;
      return fetchMock.mock.calls.length === 2
        ? reply(400, { ok: false, description: 'Bad Request' })
        : reply(200, { ok: true });
    });
    const results = await Promise.allSettled([svc.publish(post), svc.publish(post), svc.publish(post)]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(maxActive).toBe(1);
    expect(sleeps).toEqual([3000, 3000]);
  });
});
