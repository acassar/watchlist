import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config.js';
import { MEDIA_SOURCES, type MediaSource } from './media-source.js';
import { MediaRefreshService } from './media-refresh.service.js';
import { MediaSourceRegistry } from './media-source.registry.js';
import { MediaThrottlerGuard } from './media-throttler.guard.js';
import { MediaController } from './media.controller.js';
import { MediaService } from './media.service.js';
import { LinkSource } from './link/link.source.js';
import {
  HttpPageFetcher,
  PAGE_FETCHER,
  type PageFetcher,
} from './link/page-fetcher.js';
import { YouTubeSource } from './youtube/youtube.source.js';

@Module({
  controllers: [MediaController],
  providers: [
    {
      provide: YouTubeSource,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        new YouTubeSource(config.get('YOUTUBE_API_KEY')),
    },
    { provide: PAGE_FETCHER, useClass: HttpPageFetcher },
    {
      provide: LinkSource,
      inject: [PAGE_FETCHER],
      useFactory: (pages: PageFetcher) => new LinkSource(pages),
    },
    {
      // Nouvelle source (TMDB, un site reconnu…) : l'ajouter à cette liste,
      // avant LinkSource qui prend tous les liens que les autres ignorent.
      provide: MEDIA_SOURCES,
      inject: [YouTubeSource, LinkSource],
      useFactory: (youtube: YouTubeSource, link: LinkSource): MediaSource[] => [
        youtube,
        link,
      ],
    },
    MediaSourceRegistry,
    MediaService,
    MediaRefreshService,
    MediaThrottlerGuard,
  ],
  exports: [MediaService, MediaThrottlerGuard],
})
export class MediaModule {}
