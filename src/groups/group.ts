import { ConfigService } from '@nestjs/config';
import { RelayService } from '../relay/relay.service';

/** Injection token for the groups served besides the main (Israeli) one. */
export const EXTRA_GROUPS = 'EXTRA_GROUPS';

/** Another target group, with its own source channels and its own pipeline. */
export interface Group {
  name: string;
  channels: string[];
  relay: RelayService;
}

/**
 * The main settings with some of them replaced for one group. A replaced setting
 * never falls back to the main group's value, even when it is empty.
 */
export function overrideSettings(base: ConfigService, own: Record<string, string>): ConfigService {
  const get = (key: string) => (key in own ? own[key] : base.get<string>(key));
  return { get } as unknown as ConfigService;
}
