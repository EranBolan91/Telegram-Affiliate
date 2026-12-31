import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AmazonLinkService } from './amazon/amazon-link.service';
import { CaptionService } from './content/caption.service';
import { EXTRA_GROUPS } from './groups/group';
import { createItalyGroup } from './groups/italy';
import { RelayService } from './relay/relay.service';
import { SeenStore } from './store/seen.store';
import { ListenerService } from './telegram/listener.service';
import { PublisherService } from './telegram/publisher.service';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true })],
  providers: [
    AmazonLinkService,
    CaptionService,
    PublisherService,
    SeenStore,
    RelayService,
    {
      provide: EXTRA_GROUPS,
      inject: [ConfigService],
      useFactory: async (config: ConfigService) => {
        const italy = await createItalyGroup(config);
        return italy ? [italy] : [];
      },
    },
    ListenerService,
  ],
})
export class AppModule {}
