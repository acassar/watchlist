import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { GUEST_TRANSFER_TTL_MINUTES } from '@watchlist/shared';
import { createHmac } from 'node:crypto';
import type { Env } from '../config.js';

const PURPOSE = 'guest-transfer';

/**
 * Ticket de transfert d'une liste d'invité : un JWT court qui prouve que son
 * porteur avait la session de ce compte invité. Signé avec une clé dérivée,
 * pour qu'il ne vaille jamais comme jeton d'accès (et inversement).
 */
@Injectable()
export class GuestTransferTicketService {
  private readonly secret: string;

  constructor(
    private readonly jwt: JwtService,
    config: ConfigService<Env, true>,
  ) {
    this.secret = createHmac('sha256', config.get('JWT_SECRET'))
      .update(PURPOSE)
      .digest('base64url');
  }

  issue(guestId: string): Promise<string> {
    return this.jwt.signAsync(
      { sub: guestId, purpose: PURPOSE },
      {
        secret: this.secret,
        expiresIn: GUEST_TRANSFER_TTL_MINUTES * 60,
        algorithm: 'HS256',
      },
    );
  }

  /** Compte invité du ticket, ou null (expiré, falsifié, autre usage). */
  async verify(ticket: string): Promise<string | null> {
    try {
      const payload = await this.jwt.verifyAsync<{
        sub?: unknown;
        purpose?: unknown;
      }>(ticket, { secret: this.secret, algorithms: ['HS256'] });
      return payload.purpose === PURPOSE && typeof payload.sub === 'string'
        ? payload.sub
        : null;
    } catch {
      return null;
    }
  }
}
