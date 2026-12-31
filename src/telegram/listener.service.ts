import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import bigInt from 'big-integer';
import { Api, TelegramClient, utils } from 'telegram';
import { StringSession } from 'telegram/sessions';
import { NewMessage, NewMessageEvent } from 'telegram/events';
import { EXTRA_GROUPS, Group } from '../groups/group';
import { RelayService } from '../relay/relay.service';

const DEFAULT_POLL_INTERVAL_MS = 60_000;
const MIN_POLL_INTERVAL_MS = 10_000;
const POLL_BATCH = 100;

/** A channel being watched, and how far we have read it. */
export interface Source {
  chat: Api.TypeChat;
  label: string;
  /** Every post up to this id is handled. Undefined until the first successful check. */
  lastId?: number;
  /** Posts newer than `lastId` that Telegram already pushed to us. */
  pushed: Set<number>;
  /** The group this channel feeds; the main group when missing. */
  relay?: RelayService;
}

/**
 * Logs in as your separate Telegram user account (bots can't read other
 * people's channels) and forwards every new post in the source channels to
 * the relay pipeline.
 *
 * Telegram does not reliably push channel posts to API sessions, so the
 * channels are also checked for new posts every POLL_INTERVAL_MS.
 *
 * Each group is watched on its own, so a slow or failing group does not hold up
 * another, and a channel that feeds two groups is handled once for each.
 */
@Injectable()
export class ListenerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(ListenerService.name);
  private client?: TelegramClient;
  private readonly pollTimers = new Map<Map<string, Source>, NodeJS.Timeout>();
  private stopped = false;

  constructor(
    private readonly config: ConfigService,
    private readonly relay: RelayService,
    @Inject(EXTRA_GROUPS) private readonly extraGroups: Group[] = [],
  ) {}

  async onApplicationBootstrap() {
    const apiId = Number(this.config.get('TG_API_ID'));
    const apiHash = this.config.get<string>('TG_API_HASH') ?? '';
    const session = this.config.get<string>('TG_SESSION') ?? '';
    const channels = ListenerService.parseChannels(this.config.get<string>('SOURCE_CHANNELS'));

    if (!apiId || !apiHash || !session) {
      throw new Error('TG_API_ID, TG_API_HASH and TG_SESSION are required. Run `npm run login` first.');
    }
    if (channels.length === 0) {
      throw new Error('SOURCE_CHANNELS is empty.');
    }

    this.client = new TelegramClient(new StringSession(session), apiId, apiHash, { connectionRetries: 10 });
    this.client.setLogLevel('warn' as never);
    await this.client.connect();
    if (!(await this.client.checkAuthorization())) {
      throw new Error('Telegram session is not authorized. Run `npm run login` again.');
    }

    await this.watch(this.client, channels, this.relay);
    for (const group of this.extraGroups) {
      try {
        await this.watch(this.client, group.channels, group.relay, group.name);
      } catch (e) {
        this.log.error(`The ${group.name} group is off: ${(e as Error).message}`);
      }
    }
  }

  static parseChannels(raw?: string): string[] {
    return (raw ?? '')
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean);
  }

  /** Joins a group's channels and starts relaying their new posts to it. */
  private async watch(client: TelegramClient, channels: string[], relay: RelayService, name?: string) {
    // Telegram only pushes updates for channels the account has joined.
    // Numeric ids can only be looked up among chats the account is already in.
    if (channels.some((c) => ListenerService.parseSource(c).kind === 'id')) await client.getDialogs({});

    const chats: Api.TypeChat[] = [];
    for (const ch of channels) {
      try {
        chats.push(await this.resolveSource(client, ListenerService.parseSource(ch)));
      } catch (e) {
        const hint =
          ListenerService.parseSource(ch).kind === 'id'
            ? ' (join it with the listening account first, or use its invite link t.me/+...)'
            : '';
        this.log.warn(`Could not add source ${ch}: ${(e as Error).message}${hint}`);
      }
    }
    if (chats.length === 0) {
      throw new Error(`None of ${name ? `its source channels` : 'SOURCE_CHANNELS'} could be added.`);
    }

    const sources = new Map<string, Source>();
    for (const chat of chats) {
      sources.set(utils.getPeerId(chat), { chat, label: ListenerService.label(chat), pushed: new Set(), relay });
    }

    client.addEventHandler(
      (e: NewMessageEvent) => void this.onPush(sources, e),
      // gramJS calls toString() on each filter entry, so pass marked ids (-100...), not objects.
      new NewMessage({ chats: [...sources.keys()] }),
    );
    const interval = ListenerService.pollInterval(this.config.get<string>('POLL_INTERVAL_MS'));
    this.log.log(
      `${name ? `${name}: listening` : 'Listening'} to ${[...sources.values()].map((s) => s.label).join(', ')}, checking every ${interval / 1000} s`,
    );
    await this.pollLoop(sources, interval);
  }

  static pollInterval(raw?: string): number {
    const ms = Number(raw?.trim() || DEFAULT_POLL_INTERVAL_MS);
    return Number.isFinite(ms) ? Math.max(MIN_POLL_INTERVAL_MS, ms) : DEFAULT_POLL_INTERVAL_MS;
  }

  /** Checks every source of one group, then schedules the next round (rounds never overlap). */
  private async pollLoop(sources: Map<string, Source>, interval: number): Promise<void> {
    for (const source of sources.values()) {
      if (this.stopped) return;
      try {
        await this.checkSource(source);
      } catch (e) {
        this.log.warn(`Could not check ${source.label}: ${(e as Error).message}`);
      }
    }
    if (!this.stopped) {
      this.pollTimers.set(
        sources,
        setTimeout(() => void this.pollLoop(sources, interval), interval),
      );
    }
  }

  /** Relays the posts added since the last check. The first check only notes where the channel is now. */
  async checkSource(source: Source): Promise<void> {
    if (source.lastId === undefined) {
      const [latest] = await this.client!.getMessages(source.chat, { limit: 1 });
      source.lastId = latest?.id ?? 0;
      return;
    }
    // Oldest first, so a burst larger than one batch continues in the next check.
    const messages = await this.client!.getMessages(source.chat, {
      minId: source.lastId,
      limit: POLL_BATCH,
      reverse: true,
    });
    for (const msg of messages) {
      if (this.stopped) return;
      if (msg.id <= source.lastId) continue;
      source.lastId = msg.id; // before the await, so a late push of the same post is ignored
      if (source.pushed.delete(msg.id)) continue;
      await this.relayMessage(source, msg, 'check');
    }
  }

  /** A SOURCE_CHANNELS entry: public username, private invite link, or numeric channel id. */
  static parseSource(
    entry: string,
  ): { kind: 'username'; username: string } | { kind: 'invite'; hash: string } | { kind: 'id'; id: string } {
    const invite = entry.match(/t\.me\/(?:\+|joinchat\/)([\w-]+)/);
    if (invite) return { kind: 'invite', hash: invite[1] };
    if (/^-?\d+$/.test(entry)) return { kind: 'id', id: entry.startsWith('-') ? entry : `-100${entry}` };
    return { kind: 'username', username: entry.replace(/^(?:https?:\/\/)?t\.me\//, '').replace(/^@/, '') };
  }

  /** Joins the source if needed and returns the chat. */
  private async resolveSource(
    client: TelegramClient,
    src: ReturnType<typeof ListenerService.parseSource>,
  ): Promise<Api.TypeChat> {
    if (src.kind === 'invite') {
      const info = await client.invoke(new Api.messages.CheckChatInvite({ hash: src.hash }));
      if (info instanceof Api.ChatInviteAlready) return info.chat;
      const updates = await client.invoke(new Api.messages.ImportChatInvite({ hash: src.hash }));
      const chat = 'chats' in updates ? updates.chats[0] : undefined;
      if (!chat) throw new Error('joined, but Telegram returned no chat');
      return chat;
    }
    if (src.kind === 'id') {
      return (await client.getEntity(bigInt(src.id))) as Api.TypeChat;
    }
    await client.invoke(new Api.channels.JoinChannel({ channel: src.username }));
    return (await client.getEntity(src.username)) as Api.TypeChat;
  }

  private static label(chat: Api.TypeChat): string {
    if ('username' in chat && chat.username) return '@' + chat.username;
    return 'title' in chat ? `"${chat.title}"` : String(chat.id);
  }

  async onApplicationShutdown() {
    this.stopped = true;
    for (const timer of this.pollTimers.values()) clearTimeout(timer);
    await this.client?.disconnect();
  }

  private async onPush(sources: Map<string, Source>, event: NewMessageEvent) {
    const source = sources.get(String(event.chatId));
    if (source) await this.handlePush(source, event.message);
  }

  /** A post pushed by Telegram; ignored if a check already handled it. */
  async handlePush(source: Source, msg: Api.Message): Promise<void> {
    if (msg.id <= (source.lastId ?? 0) || source.pushed.has(msg.id)) return;
    source.pushed.add(msg.id);
    await this.relayMessage(source, msg, 'push');
  }

  private async relayMessage(source: Source, msg: Api.Message, via: 'push' | 'check') {
    try {
      const result = await (source.relay ?? this.relay).handle({
        source: source.label,
        text: msg.message ?? '',
        extraUrls: ListenerService.hiddenUrls(msg),
        getPhoto: msg.photo
          ? async () => {
              const data = await this.client!.downloadMedia(msg, {});
              return Buffer.isBuffer(data) ? data : undefined;
            }
          : undefined,
      });
      if (result !== 'no-links') this.log.debug(`${source.label} message ${msg.id} (${via}): ${result}`);
    } catch (e) {
      this.log.error(`Failed to relay ${source.label} message ${msg.id}: ${(e as Error).message}`);
    }
  }

  /** Deal channels often hide links behind words or inline buttons. */
  static hiddenUrls(msg: Api.Message): string[] {
    const urls: string[] = [];
    for (const ent of msg.entities ?? []) {
      if (ent instanceof Api.MessageEntityTextUrl) urls.push(ent.url);
    }
    const markup = msg.replyMarkup;
    if (markup instanceof Api.ReplyInlineMarkup) {
      for (const row of markup.rows) {
        for (const btn of row.buttons) if (btn instanceof Api.KeyboardButtonUrl) urls.push(btn.url);
      }
    }
    return urls;
  }
}
