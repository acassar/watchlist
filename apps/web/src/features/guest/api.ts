import type {
  GuestTransferPreview,
  GuestTransferRequest,
  GuestTransferResult,
  GuestTransferTicket,
} from '@watchlist/shared';
import { api } from '@/api/http';

export const guestApi = {
  /** Invité : sous /auth comme les autres routes d'identifiants. */
  transferTicket: () =>
    api<GuestTransferTicket>('/auth/guest/transfer-ticket', {
      method: 'POST',
    }),
  previewTransfer: (ticket: string) =>
    api<GuestTransferPreview>('/me/guest-transfer/preview', {
      body: { ticket },
    }),
  transfer: (body: GuestTransferRequest) =>
    api<GuestTransferResult>('/me/guest-transfer', { body }),
};
