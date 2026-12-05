// 記録の「撮る」「ギャラリー」: 保存した写真・動画 1 件につき記録 1 件を作る（コメントは後から編集で足す）
//   DOM・DB に触らない（tools/test_journal_quick.mjs で確かめる）

/**
 * @param {string} tripId
 * @param {{ id: string, takenAt: string }[]} media addMediaFiles が返した media
 * @param {Date} [now]
 * @returns {{ tripId: string, datetime: string, text: string, place: string, mood: string, mediaIds: string[], createdAt: string }[]}
 */
export function quickEntries(tripId, media, now = new Date()) {
  const createdAt = now.toISOString();
  return media.map((m) => ({ tripId, datetime: m.takenAt, text: '', place: '', mood: '', mediaIds: [m.id], createdAt }));
}
