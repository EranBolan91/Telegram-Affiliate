import { Logger } from '@nestjs/common';
import bigInt from 'big-integer';
import { Api } from 'telegram';
import { ListenerService, Source } from './listener.service';

describe('ListenerService.parseSource', () => {
  it('reads usernames with or without @ and t.me/', () => {
    expect(ListenerService.parseSource('found4uu')).toEqual({ kind: 'username', username: 'found4uu' });
    expect(ListenerService.parseSource('@found4uu')).toEqual({ kind: 'username', username: 'found4uu' });
    expect(ListenerService.parseSource('https://t.me/found4uu')).toEqual({ kind: 'username', username: 'found4uu' });
  });

  it('reads private invite links in both formats', () => {
    expect(ListenerService.parseSource('https://t.me/+AbC_12-x')).toEqual({ kind: 'invite', hash: 'AbC_12-x' });
    expect(ListenerService.parseSource('t.me/joinchat/AbC12')).toEqual({ kind: 'invite', hash: 'AbC12' });
  });

  it('reads channel ids with or without the -100 prefix', () => {
    expect(ListenerService.parseSource('2004442560')).toEqual({ kind: 'id', id: '-1002004442560' });
    expect(ListenerService.parseSource('-1002004442560')).toEqual({ kind: 'id', id: '-1002004442560' });
  });
});

describe('ListenerService channel check', () => {
  const msg = (id: number) => ({ id, message: `post ${id}`, entities: [] }) as never;

  function setup(channel: number[]) {
    const handle = jest.fn().mockResolvedValue('posted');
    const service = new ListenerService({ get: () => undefined } as never, { handle } as never);
    const getMessages = jest.fn(async (_chat: unknown, o: { limit: number; minId?: number }) =>
      o.minId === undefined ? channel.slice(-1).map(msg) : channel.filter((id) => id > o.minId!).slice(0, o.limit).map(msg),
    );
    Object.assign(service, { client: { getMessages } });
    const source: Source = { chat: {} as never, label: '@deals', pushed: new Set() };
    const relayed = () => handle.mock.calls.map(([post]) => post.text);
    return { service, source, channel, handle, getMessages, relayed };
  }

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest.spyOn(Logger.prototype, 'debug').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('does not relay old posts at startup, then relays new ones in order', async () => {
    const t = setup([1, 2, 3]);
    await t.service.checkSource(t.source);
    expect(t.relayed()).toEqual([]);
    t.channel.push(4, 5);
    await t.service.checkSource(t.source);
    await t.service.checkSource(t.source);
    expect(t.relayed()).toEqual(['post 4', 'post 5']);
  });

  it('relays a post once when it is both pushed and found by a check', async () => {
    const t = setup([1]);
    await t.service.checkSource(t.source);
    t.channel.push(2, 3);
    await t.service.handlePush(t.source, msg(3)); // push first; post 2 was never pushed
    await t.service.checkSource(t.source);
    await t.service.handlePush(t.source, msg(2)); // late push
    expect(t.relayed()).toEqual(['post 3', 'post 2']);
    expect(t.source.pushed.size).toBe(0);
  });

  it('catches up over several checks after a large burst', async () => {
    const t = setup([1]);
    await t.service.checkSource(t.source);
    for (let id = 2; id <= 151; id++) t.channel.push(id);
    await t.service.checkSource(t.source);
    await t.service.checkSource(t.source);
    expect(t.handle).toHaveBeenCalledTimes(150);
  });

  it('retries from the same place when Telegram fails, and one bad post does not stop the rest', async () => {
    const t = setup([1]);
    await t.service.checkSource(t.source);
    t.channel.push(2, 3);
    t.getMessages.mockRejectedValueOnce(new Error('timeout'));
    await expect(t.service.checkSource(t.source)).rejects.toThrow('timeout');
    t.handle.mockRejectedValueOnce(new Error('bad post'));
    await t.service.checkSource(t.source);
    expect(t.relayed()).toEqual(['post 2', 'post 3']);
  });

  it('watches each group separately, and a failing extra group does not stop the main one', async () => {
    const main = { handle: jest.fn().mockResolvedValue('posted') };
    const italy = { handle: jest.fn().mockRejectedValue(new Error('Italy is down')) };
    const service = new ListenerService({ get: () => undefined } as never, main as never);
    const ids: Record<string, number> = { shared: 11, onlyItaly: 12 };
    const handlers: ((e: unknown) => void)[] = [];
    const client = {
      invoke: jest.fn(),
      getEntity: async (name: string) => new Api.Channel({ id: bigInt(ids[name]), title: name } as never),
      getMessages: async () => [msg(1)],
      addEventHandler: (fn: (e: unknown) => void, filter: { chats: string[] }) =>
        handlers.push((e) => filter.chats.includes(String((e as { chatId: string }).chatId)) && fn(e)),
      disconnect: jest.fn(),
    };
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const watch = (channels: string[], relay: unknown, name?: string) =>
      (service as never as { watch: (...a: unknown[]) => Promise<void> }).watch(client, channels, relay, name);
    await watch(['shared'], main);
    await watch(['shared', 'onlyItaly'], italy, 'Italy');

    for (const h of handlers) h({ chatId: '-10011', message: msg(2) });
    for (const h of handlers) h({ chatId: '-10012', message: msg(3) });
    await new Promise((r) => setImmediate(r));
    await service.onApplicationShutdown();
    expect(main.handle.mock.calls.map(([p]) => p.text)).toEqual(['post 2']);
    expect(italy.handle.mock.calls.map(([p]) => p.text)).toEqual(['post 2', 'post 3']);
  });

  it('reads the interval setting safely', () => {
    expect(ListenerService.pollInterval(undefined)).toBe(60_000);
    expect(ListenerService.pollInterval('')).toBe(60_000);
    expect(ListenerService.pollInterval('abc')).toBe(60_000);
    expect(ListenerService.pollInterval('5')).toBe(10_000);
    expect(ListenerService.pollInterval('120000')).toBe(120_000);
  });
});
