import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config.js';
import { MemoryPushTransport } from './memory-push.transport.js';
import { PUSH_TRANSPORT, type PushTransport } from './push-transport.js';
import { PushController } from './push.controller.js';
import { PushService } from './push.service.js';
import { WebPushTransport } from './web-push.transport.js';

@Module({
  controllers: [PushController],
  providers: [
    {
      provide: PUSH_TRANSPORT,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): PushTransport => {
        if (config.get('PUSH_TRANSPORT', { infer: true }) === 'memory') {
          return new MemoryPushTransport();
        }
        return new WebPushTransport({
          subject:
            config.get('VAPID_SUBJECT') ??
            `mailto:${config.get('MAIL_FROM_EMAIL')}`,
          publicKey: config.get('VAPID_PUBLIC_KEY') ?? '',
          privateKey: config.get('VAPID_PRIVATE_KEY') ?? '',
        });
      },
    },
    PushService,
  ],
})
export class PushModule {}
