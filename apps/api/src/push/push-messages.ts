import type { Locale, PushPayload } from '@watchlist/shared';

export interface DigestContent {
  groupId: string;
  groupName: string;
  count: number;
  /** Prénom de l'auteur s'il est seul et toujours connu. */
  authorName: string | null;
  /** Titre ajouté, s'il est seul et lisible. */
  title: string | null;
}

/** Texte de la notification « nouveaux titres », dans la langue du membre. */
export function digestPayload(locale: Locale, c: DigestContent): PushPayload {
  const fr = locale === 'fr';
  let body: string;
  if (c.count === 1 && c.authorName && c.title) {
    body = fr
      ? `${c.authorName} a ajouté « ${c.title} ». Votre avis ?`
      : `${c.authorName} added “${c.title}”. What do you think?`;
  } else if (c.count === 1) {
    body = fr
      ? c.authorName
        ? `${c.authorName} a ajouté un titre. Votre avis ?`
        : 'Un nouveau titre attend votre avis.'
      : c.authorName
        ? `${c.authorName} added a title. What do you think?`
        : 'A new title is waiting for your opinion.';
  } else if (c.authorName) {
    body = fr
      ? `${c.authorName} a ajouté ${c.count} titres. Votre avis ?`
      : `${c.authorName} added ${c.count} titles. What do you think?`;
  } else {
    body = fr
      ? `${c.count} nouveaux titres attendent votre avis.`
      : `${c.count} new titles are waiting for your opinion.`;
  }
  return {
    title: c.groupName,
    body,
    tag: `titles-${c.groupId}`,
    url: '/pending',
  };
}
