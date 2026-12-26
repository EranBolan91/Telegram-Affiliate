import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import bigInt from 'big-integer';
import { Api, TelegramClient, utils } from 'telegram';
import { StringSession } from 'telegram/sessions';
import { NewMessage, NewMessageEvent } from 'telegram/events';
import { RelayService } from '../relay/relay.service';

/**
 * Logs in as your separate Telegram user account (bots can't read other
 * people's channels) and forwards every new post in the source channels to
 * the relay pipeline.
 */
@Injectable()
export class ListenerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(ListenerService.name);
  private client?: TelegramClient;

  constructor(
    private readonly config: ConfigService,
    private readonly relay: RelayService,
  ) {}

  async onApplicationBootstrap() {
    const apiId = Number(this.config.get('TG_API_ID'));
    const apiHash = this.config.get<string>('TG_API_HASH') ?? '';
    const session = this.config.get<string>('TG_SESSION') ?? '';
    const channels = (this.config.get<string>('SOURCE_CHANNELS') ?? '')
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean);

    if (!apiId || !apiHash || !session) {
      this.log.error('TG_API_ID, TG_API_HASH and TG_SESSION are required. Run `npm run login` first.');
      return;
    }
    if (channels.length === 0) {
      this.log.error('SOURCE_CHANNELS is empty.');
      return;
    }

    this.client = new TelegramClient(new StringSession(session), apiId, apiHash, { connectionRetries: 10 });
    this.client.setLogLevel('warn' as never);
    await this.client.connect();
    if (!(await this.client.checkAuthorization())) {
      this.log.error('Telegram session is not authorized. Run `npm run login` again.');
      return;
    }

    // Telegram only pushes updates for channels the account has joined.
    // Numeric ids can only be looked up among chats the account is already in.
    if (channels.some((c) => ListenerService.parseSource(c).kind === 'id')) await this.client.getDialogs({});

    const chats: Api.TypeChat[] = [];
    for (const ch of channels) {
      try {
        chats.push(await this.resolveSource(this.client, ListenerService.parseSource(ch)));
      } catch (e) {
        const hint =
          ListenerService.parseSource(ch).kind === 'id'
            ? ' (join it with the listening account first, or use its invite link t.me/+...)'
            : '';
        this.log.warn(`Could not add source ${ch}: ${(e as Error).message}${hint}`);
      }
    }
    if (chats.length === 0) {
      this.log.error('None of SOURCE_CHANNELS could be added.');
      return;
    }

    this.client.addEventHandler(
      (e: NewMessageEvent) => void this.onMessage(e),
      // gramJS calls toString() on each filter entry, so pass marked ids (-100...), not objects.
      new NewMessage({ chats: chats.map((c) => utils.getPeerId(c)) }),
    );
    this.log.log(`Listening to ${chats.map(ListenerService.label).join(', ')}`);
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
    await this.client?.disconnect();
  }

  private async onMessage(event: NewMessageEvent) {
    const msg = event.message;
    try {
      const chat = (await msg.getChat()) as { username?: string; title?: string } | undefined;
      const result = await this.relay.handle({
        source: chat?.username ? '@' + chat.username : chat?.title ?? 'unknown',
        text: msg.message ?? '',
        extraUrls: ListenerService.hiddenUrls(msg),
        getPhoto: msg.photo
          ? async () => {
              const data = await this.client!.downloadMedia(msg, {});
              return Buffer.isBuffer(data) ? data : undefined;
            }
          : undefined,
      });
      if (result !== 'no-links') this.log.debug(`Message ${msg.id}: ${result}`);
    } catch (e) {
      this.log.error(`Failed to relay message ${msg.id}: ${(e as Error).message}`);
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
