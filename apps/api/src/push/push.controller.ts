import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import {
  pushSubscriptionRequestSchema,
  pushUnsubscribeRequestSchema,
  type PushConfig,
  type PushSubscriptionRequest,
  type PushUnsubscribeRequest,
} from '@watchlist/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/current-user.decorator.js';
import { Public } from '../auth/public.decorator.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { PushService } from './push.service.js';

@Controller('push')
export class PushController {
  constructor(private readonly push: PushService) {}

  /** Clé publique VAPID (null : notifications désactivées sur ce serveur). */
  @Public()
  @Get('config')
  config(): PushConfig {
    return this.push.getConfig();
  }

  @Post('subscriptions')
  @HttpCode(HttpStatus.NO_CONTENT)
  subscribe(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(pushSubscriptionRequestSchema))
    body: PushSubscriptionRequest,
  ): Promise<void> {
    return this.push.subscribe(user.id, body);
  }

  @Delete('subscriptions')
  @HttpCode(HttpStatus.NO_CONTENT)
  unsubscribe(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(pushUnsubscribeRequestSchema))
    body: PushUnsubscribeRequest,
  ): Promise<void> {
    return this.push.unsubscribe(user.id, body.endpoint);
  }
}
