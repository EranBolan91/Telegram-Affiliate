import { createServer, IncomingHttpHeaders, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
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

describe('CaptionService with a local model', () => {
  let server: Server;
  let reply: (body: any, res: ServerResponse) => void;
  let requests: { body: any; headers: IncomingHttpHeaders }[];

  const answer = (text: string, stop_reason = 'end_turn') => (_: unknown, res: ServerResponse) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'text', text }], stop_reason, usage: {} }));
  };
  const service = (extra = {}) => {
    const { port } = server.address() as AddressInfo;
    const env = { AI_BASE_URL: `http://127.0.0.1:${port}`, AI_MODEL: 'gemma4:12b', ANTHROPIC_API_KEY: 'real-secret', ...extra };
    return new CaptionService({ get: (k: keyof typeof env) => env[k] } as never);
  };

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    requests = [];
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => (raw += d));
      req.on('end', () => {
        requests.push({ body: JSON.parse(raw), headers: req.headers });
        reply(requests[0].body, res);
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });

  it('posts the rewrite, and never sends the real key to the custom address', async () => {
    reply = answer('Great bottle, $9.99');
    expect(await service().write('Bottle $9.99')).toBe('Great bottle, $9.99');
    expect(requests[0].body).toMatchObject({ model: 'gemma4:12b', thinking: { type: 'disabled' } });
    expect(JSON.stringify(requests[0].headers)).not.toContain('real-secret');
  });

  it('falls back to the source text for a wrong price, a cut-off answer, an error or a timeout', async () => {
    reply = answer('Great bottle, $8.99');
    expect(await service().write('Bottle $9.99')).toBe('Bottle $9.99');
    reply = answer('Great bottle, $9.99', 'max_tokens');
    expect(await service().write('Bottle $9.99')).toBe('Bottle $9.99');
    reply = (_, res) => void res.writeHead(500).end();
    expect(await service().write('Bottle $9.99')).toBe('Bottle $9.99');
    reply = () => undefined; // never answers
    expect(await service({ AI_TIMEOUT_MS: '200' }).write('Bottle $9.99')).toBe('Bottle $9.99');
  });

  it('does not ask the model to write about a post without text', async () => {
    expect(await service().write('https://amzn.to/x')).toBe('');
    expect(requests).toHaveLength(0);
  });
});
