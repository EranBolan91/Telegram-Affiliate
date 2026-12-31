import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AmazonLinkService } from '../amazon/amazon-link.service';
import { CaptionService } from '../content/caption.service';
import { RelayService } from '../relay/relay.service';
import { SeenStore } from '../store/seen.store';
import { ListenerService } from '../telegram/listener.service';
import { PublisherService } from '../telegram/publisher.service';
import { Group, overrideSettings } from './group';

const STORE = 'amazon.it';
/** Stands in for the missing tag in trial-run logs; never sent to Telegram. */
const PLACEHOLDER_TAG = 'NO-ITALIAN-TAG-YET';

/** Why the Italian group may not post for real yet; empty when it may. */
export function italyBlockers(config: ConfigService): string[] {
  const value = (key: string) => (config.get<string>(key) ?? '').trim();
  const blockers: string[] = [];

  const tag = value('IT_AMAZON_TAG');
  const otherStores = [...AmazonLinkService.parseTags(value('AMAZON_TAGS'))].filter(([domain]) => domain !== STORE);
  const sameTag = otherStores.find(([, t]) => t.toLowerCase() === tag.toLowerCase());
  if (!tag) blockers.push('IT_AMAZON_TAG is empty');
  else if (sameTag) blockers.push(`IT_AMAZON_TAG is the ${sameTag[0]} tag, not an Italian one`);
  else if (!/^[\w-]+-21$/.test(tag)) blockers.push('IT_AMAZON_TAG is not an amazon.it tag (they end with -21)');

  const chat = value('IT_TARGET_CHAT');
  if (!chat) blockers.push('IT_TARGET_CHAT is empty');
  else if (chat.toLowerCase() === value('TARGET_CHAT').toLowerCase()) {
    blockers.push('IT_TARGET_CHAT is the same chat as TARGET_CHAT');
  }
  return blockers;
}

/** The Italian group's settings, or null when IT_SOURCE_CHANNELS is empty (group off). */
export function italySettings(config: ConfigService): ConfigService | null {
  const value = (key: string, fallback = '') => (config.get<string>(key) ?? '').trim() || fallback;
  if (!value('IT_SOURCE_CHANNELS')) return null;

  const blockers = italyBlockers(config);
  // Live only when both switches say so and nothing is missing.
  const live =
    blockers.length === 0 &&
    value('DRY_RUN', 'true').toLowerCase() === 'false' &&
    value('IT_DRY_RUN', 'true').toLowerCase() === 'false';

  return overrideSettings(config, {
    GROUP_NAME: 'Italy',
    SOURCE_CHANNELS: value('IT_SOURCE_CHANNELS'),
    TARGET_CHAT: value('IT_TARGET_CHAT'),
    AMAZON_TAGS: `${STORE}=${blockers.some((b) => b.startsWith('IT_AMAZON_TAG')) ? PLACEHOLDER_TAG : value('IT_AMAZON_TAG')}`,
    CAPTION_LANGUAGE: 'Italian',
    REMOVE_LINES: value('IT_REMOVE_LINES'),
    AD_LABEL: value('IT_AD_LABEL', 'Pubblicità'),
    BUY_LABEL: value('IT_BUY_LABEL', 'Acquista su Amazon'),
    DISCLOSURE: value('IT_DISCLOSURE', 'In qualità di Affiliato Amazon io ricevo un guadagno dagli acquisti idonei.'),
    DRY_RUN: live ? 'false' : 'true',
  });
}

export async function createItalyGroup(config: ConfigService): Promise<Group | null> {
  const settings = italySettings(config);
  if (!settings) return null;

  const log = new Logger('Italy');
  const blockers = italyBlockers(config);
  if (blockers.length) log.warn(`Trial run only, nothing will be posted: ${blockers.join('; ')}`);
  else if (settings.get('DRY_RUN') === 'true') log.log('Trial run (DRY_RUN or IT_DRY_RUN is not false)');

  // A separate file, so the two groups never hide each other's deals.
  const seen = new SeenStore((process.env.SEEN_FILE ?? 'data/seen.json').replace(/(\.json)?$/, '.it.json'));
  await seen.onModuleInit();

  return {
    name: 'Italy',
    channels: ListenerService.parseChannels(settings.get<string>('SOURCE_CHANNELS')),
    relay: new RelayService(
      new AmazonLinkService(settings),
      new CaptionService(settings),
      new PublisherService(settings),
      seen,
      settings,
    ),
  };
}
