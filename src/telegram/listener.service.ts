import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Api, TelegramClient } from 'telegram';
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
      .map((c) => c.trim().replace(/^@/, ''))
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
    for (const ch of channels) {
      try {
        await this.client.invoke(new Api.channels.JoinChannel({ channel: ch }));
      } catch (e) {
        this.log.warn(`Could not join @${ch}: ${(e as Error).message}`);
      }
    }

    this.client.addEventHandler((e: NewMessageEvent) => void this.onMessage(e), new NewMessage({ chats: channels }));
    this.log.log(`Listening to ${channels.map((c) => '@' + c).join(', ')}`);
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
