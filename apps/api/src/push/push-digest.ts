import {
  PUSH_COOLDOWN_MINUTES,
  PUSH_DEBOUNCE_MINUTES,
} from '@watchlist/shared';
import type { Tx } from '../groups/groups.service.js';

const DEBOUNCE_MS = PUSH_DEBOUNCE_MINUTES * 60_000;
const COOLDOWN_MS = PUSH_COOLDOWN_MINUTES * 60_000;

export interface AddedTitles {
  groupId: string;
  /** Membre qui a ajouté (pas prévenu de ses propres ajouts). Null : inconnu. */
  authorId: string | null;
  count: number;
  /** Dernier titre ajouté, nommé dans la notification s'il est seul. */
  lastTitleId: string;
}

/**
 * Note des titres ajoutés pour chaque autre membre du groupe qui a au moins
 * un appareil abonné. La notification part 5 minutes après ce dernier ajout
 * (le délai repart à chaque ajout), et jamais moins d'1 heure après la
 * précédente. À appeler dans la transaction de l'ajout : tout est en base,
 * un redémarrage ne perd rien.
 */
export async function queueTitleNotifications(
  tx: Tx,
  added: AddedTitles,
  now = new Date(),
): Promise<void> {
  if (added.count <= 0) return;
  const dueAt = new Date(now.getTime() + DEBOUNCE_MS);
  await tx.$executeRaw`
    INSERT INTO push_digests (group_id, user_id, pending_count, author_id, last_title_id, due_at)
    SELECT gm.group_id, gm.user_id, ${added.count}, ${added.authorId}::uuid, ${added.lastTitleId}::uuid, ${dueAt}
    FROM group_members gm
    WHERE gm.group_id = ${added.groupId}::uuid
      AND gm.user_id IS DISTINCT FROM ${added.authorId}::uuid
      AND EXISTS (SELECT 1 FROM push_subscriptions ps WHERE ps.user_id = gm.user_id)
    ON CONFLICT (group_id, user_id) DO UPDATE SET
      several_authors = push_digests.several_authors OR (
        push_digests.pending_count > 0
        AND (push_digests.author_id IS NULL
          OR push_digests.author_id IS DISTINCT FROM EXCLUDED.author_id)),
      author_id = CASE WHEN push_digests.pending_count = 0
        THEN EXCLUDED.author_id ELSE push_digests.author_id END,
      pending_count = push_digests.pending_count + EXCLUDED.pending_count,
      last_title_id = EXCLUDED.last_title_id,
      due_at = GREATEST(
        EXCLUDED.due_at,
        push_digests.last_sent_at + ${COOLDOWN_MS} * interval '1 millisecond')`;
}
