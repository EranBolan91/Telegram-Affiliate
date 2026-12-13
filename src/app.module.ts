import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AmazonLinkService } from './amazon/amazon-link.service';
import { CaptionService } from './content/caption.service';
import { RelayService } from './relay/relay.service';
import { SeenStore } from './store/seen.store';
import { ListenerService } from './telegram/listener.service';
import { PublisherService } from './telegram/publisher.service';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true })],
  providers: [AmazonLinkService, CaptionService, PublisherService, SeenStore, RelayService, ListenerService],
})
export class AppModule {}
