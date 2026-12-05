// ワンタップ思い出ムービー: 素材選び・タイムライン組み立て（DOM を使わない純粋関数）
//
// planMovie() が返す clips はエディタの Clip と同じ形。日付カードは kind:'text' のクリップ
//   {id, kind:'text', mediaId:null, text, duration, transition, caption:'', captionPos, motion:'none', start:0, end:0}
// タイトル・日付カード・エンディングの文字は「作成したときの表示言語」で作る（保存後は利用者が自由に編集する）
import { buildTimeline, knownDuration } from './engine.js';
import { t as tr, lang } from '../../i18n.js';
import { fmtDate } from '../../ui.js';

/** 雰囲気ごとのテンポ */
export const MOODS = {
  pop:   { label: tr('ポップ'),   photo: 2.5, photoMin: 1.8, photoMax: 4.2, video: 3.0, text: 2.2 },
  calm:  { label: tr('しっとり'), photo: 3.4, photoMin: 2.6, photoMax: 5.5, video: 3.6, text: 2.8 },
  genki: { label: tr('元気'),     photo: 1.9, photoMin: 1.3, photoMax: 3.2, video: 2.6, text: 1.8 },
};
export const LENGTHS = [30, 60, 90];
const DUP_SEC = 4;          // これ以内に続けて撮った写真は「ほぼ同じ」とみなす
const CAPTION_MAX = 24;
const ROUTE_MAX = 3;
const SEP = lang === 'ja' ? '・' : ' · '; // i18n-ok

const pad = (n) => String(n).padStart(2, '0');
/** Date → 'YYYY-MM-DD'（ローカル時刻） */
export function ymd(d) {
  const dt = new Date(d);
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}
function dayDiff(a, b) {
  return Math.round((new Date(a + 'T00:00:00') - new Date(b + 'T00:00:00')) / 864e5);
}
function shortDate(d) {
  return fmtDate(d); // ja: 12/2(火) / en: Tue, 12/2
}
const timeOf = (m) => m.takenAt || m.createdAt || '';
const ms = (m) => { const t = Date.parse(timeOf(m)); return Number.isFinite(t) ? t : 0; };
const r1 = (v) => Math.round(v * 10) / 10;

export function truncate(s, n) {
  const chars = [...String(s || '').trim()];
  return chars.length > n ? chars.slice(0, n - 1).join('') + '…' : chars.join('');
}

/**
 * 素材を旅の日ごとに振り分ける。
 * 旅程の前後1日までは近い日に寄せ、それより離れたものは外す。
 * 旅程の範囲に入る素材が半分未満（日付未設定・旅程の入力ミスなど）のときは撮影日そのものを「日」とする。
 * @returns {{days: string[], byDay: Map<string, object[]>, skipped: number}}
 */
export function assignDays(media, tripDays = []) {
  const sorted = media.slice().sort((a, b) => ms(a) - ms(b));
  const own = () => {
    const byDay = new Map();
    for (const m of sorted) { const d = ymd(timeOf(m)); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(m); }
    return { days: [...byDay.keys()], byDay, skipped: 0 };
  };
  if (!tripDays.length) return own();
  const first = tripDays[0], last = tripDays.at(-1);
  const near = sorted.filter((m) => { const d = ymd(timeOf(m)); return dayDiff(d, first) >= -1 && dayDiff(d, last) <= 1; });
  if (near.length < sorted.length / 2) return own();
  const byDay = new Map(tripDays.map((d) => [d, []]));
  for (const m of near) {
    let d = ymd(timeOf(m));
    if (d < first) d = first; else if (d > last) d = last;
    byDay.get(d).push(m);
  }
  return { days: tripDays.slice(), byDay, skipped: sorted.length - near.length };
}

/** 数秒以内に続けて撮った素材をまとめ、各まとまりから1つ残す（お気に入り > キャプションあり > 動画 > 先頭） */
export function dedupe(list, gapSec = DUP_SEC) {
  const out = [];
  let group = [];
  const flush = () => {
    if (!group.length) return;
    const score = (m) => (m.favorite ? 4 : 0) + (m.caption?.trim() ? 2 : 0) + (m.type === 'video' ? 1 : 0);
    out.push(group.reduce((best, m) => (score(m) > score(best) ? m : best), group[0]));
    group = [];
  };
  for (const m of list) {
    const prev = group.at(-1);
    if (prev && Math.abs(ms(m) - ms(prev)) > gapSec * 1000) flush();
    group.push(m);
  }
  flush();
  return out;
}

/** 合計 n を重み（件数）に比例して配分。素材がある日は最低1件、各日の件数は上限 */
export function allocate(counts, n) {
  const total = counts.reduce((s, c) => s + c, 0);
  const out = counts.map(() => 0);
  if (!total || n <= 0) return out;
  n = Math.min(n, total);
  const active = counts.map((c, i) => (c ? i : -1)).filter((i) => i >= 0);
  if (n <= active.length) {
    // 足りないときは素材の多い日から1件ずつ（ただし日付順に偏らないよう間引く）
    const step = active.length / n;
    for (let k = 0; k < n; k++) out[active[Math.floor(k * step + step / 2)]] = 1;
    return out;
  }
  active.forEach((i) => { out[i] = 1; });
  let left = n - active.length;
  const rest = counts.map((c, i) => Math.max(0, c - out[i]));
  const restTotal = rest.reduce((s, c) => s + c, 0);
  const exact = rest.map((c) => (c / restTotal) * left);
  exact.forEach((x, i) => { const f = Math.min(rest[i], Math.floor(x)); out[i] += f; left -= f; });
  const order = exact.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0]);
  while (left > 0) {
    let moved = false;
    for (const [, i] of order) { if (left > 0 && out[i] < counts[i]) { out[i]++; left--; moved = true; } }
    if (!moved) break;
  }
  return out;
}

/** 1日の中から k 件を選ぶ: お気に入りを優先し、残りは時間的に均等に。戻り値は撮影順 */
export function pickSpread(list, k) {
  if (k >= list.length) return list.slice();
  if (k <= 0) return [];
  const chosen = new Set();
  const favs = list.filter((m) => m.favorite);
  if (favs.length >= k) {
    // お気に入りだけで埋まる場合もお気に入りの中で均等に
    return pickSpread(favs.map((m) => ({ ...m, favorite: false, __ref: m })), k).map((x) => x.__ref);
  }
  favs.forEach((m) => chosen.add(m));
  const rest = list.filter((m) => !chosen.has(m));
  const need = k - chosen.size;
  for (let j = 0; j < need; j++) {
    const idx = Math.min(rest.length - 1, Math.floor(((j + 0.5) * rest.length) / need));
    chosen.add(rest[idx]);
  }
  return list.filter((m) => chosen.has(m));
}

/** 動画のハイライト（真ん中あたり）の区間 */
export function highlight(m, len) {
  const d = knownDuration(m);
  if (!d) return { start: 0, end: r1(len) };
  if (d <= len + 0.2) return { start: 0, end: r1(Math.max(0.3, d)) };
  const start = r1(Math.max(0, d / 2 - len / 2));
  return { start, end: r1(Math.min(d, start + len)) };
}

/** その日の予定から「清水寺 → 湯豆腐ランチ → 哲学の道」 */
export function dayRoute(plans, day, max = ROUTE_MAX) {
  const list = plans
    .filter((p) => p.date === day && (p.title || p.place))
    .sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99') || (a.order ?? 0) - (b.order ?? 0));
  const names = [];
  for (const p of list) {
    const n = truncate(p.title || p.place, 14);
    if (n && !names.includes(n)) names.push(n);
  }
  if (!names.length) return '';
  return names.slice(0, max).join(' → ') + (names.length > max ? ' …' : '');
}

/** media.caption → それを含む日記の1行目（各日記は1回だけ使う） */
export function captionFor(m, entries, usedEntries) {
  if (m.caption?.trim()) return truncate(m.caption.split('\n')[0], CAPTION_MAX);
  const e = entries.find((x) => x.mediaIds?.includes(m.id) && x.text?.trim() && !usedEntries.has(x.id));
  if (!e) return '';
  usedEntries.add(e.id);
  const line = e.text.split('\n').map((s) => s.trim()).find(Boolean) || '';
  return truncate(line, CAPTION_MAX);
}

/** エンディングの数字 「3日間・12スポット・写真86枚」 */
export function statsLine({ nDays, nSpots, nPhotos, nVideos }) {
  return [
    nDays ? tr('{n}日間', { n: nDays }) : null,
    nSpots ? tr('{n}スポット', { n: nSpots }) : null,
    nPhotos ? tr('写真{n}枚', { n: nPhotos }) : null,
    nVideos ? tr('動画{n}本', { n: nVideos }) : null,
  ].filter(Boolean).join(SEP);
}

/** 切り替え（雰囲気ごと）。i はクリップの通し番号 */
function transitionFor(mood, kind, i) {
  if (mood === 'calm') return 'fade';
  if (mood === 'genki') return kind === 'text' ? 'fade' : 'cut';
  return kind === 'text' || i % 3 === 2 ? 'fade' : 'cut'; // pop: カット中心でときどきフェード
}

let seq = 0;
const defaultUid = () => 'mv' + Date.now().toString(36) + (seq++).toString(36);

/**
 * ムービーを組み立てる
 * @param {object} p
 * @param {object} p.trip
 * @param {string[]} p.tripDays  旅の日付（'YYYY-MM-DD'）
 * @param {object[]} p.media / p.plans / p.entries
 * @param {number} p.length 目標秒数
 * @param {'pop'|'calm'|'genki'} p.mood
 * @param {string} p.titleText / p.aspect
 * @param {Function} [p.uid]
 * @returns {{clips, settings, total, stats}}
 */
export function planMovie({ trip, tripDays = [], media, plans = [], entries = [], length = 60, mood = 'pop', aspect = '9:16', titleText = '', uid = defaultUid }) {
  const M = MOODS[mood] || MOODS.pop;
  const usable = media.filter((m) => m && (m.type === 'image' || m.type === 'video'));
  const { days, byDay } = assignDays(usable, tripDays);
  const dayLists = days.map((d) => dedupe(byDay.get(d) || []));
  const daysWithMedia = days.filter((_, i) => dayLists[i].length);
  const showDayCards = daysWithMedia.length >= 2;

  const nPhotos = usable.filter((m) => m.type === 'image').length;
  const nVideos = usable.length - nPhotos;
  const spots = new Set(plans.filter((p) => p.title || p.place).map((p) => (p.place || p.title).trim()));
  const nDays = tripDays.length || days.length;
  const stats = { nDays, nSpots: spots.size, nPhotos, nVideos, nDaysWithMedia: daysWithMedia.length };

  const settings = {
    // 文字の見た目: ポップ（既定の雰囲気）は上品な標準スタイルで。しっとり・元気はそれぞれのスタイル
    aspect, style: mood === 'pop' ? '' : mood,
    titleOn: true, titleText: titleText || trip?.title || '',
    endOn: true, endText: [tr('また行こう！'), statsLine(stats)].filter(Boolean).join('\n'),
    bgmVolume: 0.6, keepAudio: true, videoVolume: mood === 'calm' ? 0.5 : 0.8,
  };

  // ---- 必要な件数を見積もる ----
  const pool = dayLists.flat();
  const vidShare = pool.length ? pool.filter((m) => m.type === 'video').length / pool.length : 0;
  const fadeShare = mood === 'calm' ? 1 : mood === 'genki' ? 0 : 0.34;
  const per = (vidShare * M.video + (1 - vidShare) * M.photo) - fadeShare * 0.6;
  const overhead = 3 + 3.5 - 0.6 + (showDayCards ? daysWithMedia.length * M.text : 0);
  let n = Math.max(1, Math.round((length - overhead) / per));

  const build = (count) => {
    const quotas = allocate(dayLists.map((l) => l.length), count);
    const clips = [];
    const usedEntries = new Set();
    let imgIdx = 0, i = 0;
    days.forEach((day, di) => {
      const picks = pickSpread(dayLists[di], quotas[di]);
      if (!picks.length) return;
      if (showDayCards) {
        const route = dayRoute(plans, day);
        const label = `DAY ${di + 1}`;
        clips.push({
          id: uid(), kind: 'text', mediaId: null,
          text: [label, /^\d{4}-\d{2}-\d{2}$/.test(day) ? shortDate(day) : '', route].filter(Boolean).join('\n'),
          duration: M.text, transition: transitionFor(mood, 'text', i++),
          caption: '', captionPos: 'bottom', motion: 'none', start: 0, end: 0,
        });
      }
      for (const m of picks) {
        const isVid = m.type === 'video';
        const hl = isVid ? highlight(m, M.video) : { start: 0, end: 0 };
        clips.push({
          id: uid(), mediaId: m.id, kind: m.type,
          start: hl.start, end: hl.end,
          duration: M.photo,
          caption: captionFor(m, entries, usedEntries), captionPos: 'bottom',
          transition: transitionFor(mood, m.type, i++),
          motion: isVid ? 'none' : (imgIdx++ % 2 ? 'out' : 'in'),
        });
      }
    });
    return clips;
  };

  const mediaMap = new Map(usable.map((m) => [m.id, m]));
  const totalOf = (clips) => buildTimeline({ settings, clips }, mediaMap).total;

  let clips = build(n);
  // 長すぎる → 減らす / 短すぎて素材が余っている → 増やす
  for (let guard = 0; guard < 200; guard++) {
    const t = totalOf(clips);
    if (t > length + M.photoMin * 0.5 && n > 1) { n--; clips = build(n); continue; }
    if (t < length - M.photo && n < pool.length) {
      const next = build(n + 1);
      if (totalOf(next) <= length + 0.5) { n++; clips = next; continue; }
    }
    break;
  }

  // 写真の表示時間で目標の長さに合わせる
  const photos = clips.filter((c) => c.kind === 'image');
  for (let pass = 0; pass < 4 && photos.length; pass++) {
    const diff = length - totalOf(clips);
    if (Math.abs(diff) < 0.15) break;
    const free = photos.filter((c) => (diff > 0 ? c.duration < M.photoMax : c.duration > M.photoMin));
    if (!free.length) break;
    const d = diff / free.length;
    for (const c of free) c.duration = r1(Math.min(M.photoMax, Math.max(M.photoMin, c.duration + d)));
  }
  return { clips, settings, total: totalOf(clips), stats, used: clips.filter((c) => c.mediaId).length };
}
