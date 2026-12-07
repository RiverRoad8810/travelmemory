// 旅アルバム: ページ構成の自動作成とレイアウト変更（DOM を使わない純粋関数）
//
// planBook({ trip, media, plans, entries, expenses }) → pages[]
// ページの形（render.js が描く）:
//   { id, type, variant?, day?: 'YYYY-MM-DD', dayIndex?: 1 始まり,
//     mediaIds: [], focus: { [mediaId]: [fx, fy] }, captions: { [mediaId]: '...' },
//     title?, subtitle?, text?, meta?: { time?, place?, mood?, moodLabel?, label?, dateRange?: {start, end}（表紙・裏表紙） },
//     createdAt?（裏表紙）,
//     ※ title が無いページは描画側の標準の見出しを使う（目次・ルート・まとめ）
//     items?: [{ time, title, place, category, page? }],
//     stats?: { days, places, photos, entries, total, perPerson, currency: 'JPY', topMoodLabel } }
//
// 方針
// - 写真のみ使う（動画は使わない。サムネイルは解像度が低く、紙面で粗く見えるため）
// - 10 秒以内の連写は 1 枚にまとめる（お気に入り > 解像度）
// - 全体 12〜32 ページ（写真が少ないときは 12 未満もある）、1 日 8 ページまで
// - 同じ種類のページを続けない / 4 ページ連続で写真 10 枚まで / 全面写真は 4 ページに 1 回まで /
//   写真 3〜4 枚のページの次は「休み」ページ（写真 1 枚・日記・ルート）
import { uid as dbUid } from '../../db.js';
import { totalJPY } from '../money.js';
import { t, lang } from '../../i18n.js';
import { fmtDate } from '../../ui.js';

// 保存データ（日本語のまま保存し、表示側で t() に通す）。動的キー: 最高 / 楽しい / のんびり / おいしい / 感動 / つかれた / かなしい
export const MOODS = { best: '最高', fun: '楽しい', relax: 'のんびり', yum: 'おいしい', wow: '感動', tired: 'つかれた', sad: 'かなしい' }; // i18n-ok
const EMOJI_MOOD = { '😆': 'best', '😊': 'fun', '😌': 'relax', '😋': 'yum', '🤩': 'wow', '😴': 'tired', '😢': 'sad' };
/** 古いデータは絵文字で入っていることがある → キーにそろえる */
export function moodKey(m) {
  if (!m) return '';
  if (MOODS[m]) return m;
  return EMOJI_MOOD[m] || EMOJI_MOOD[String(m).trim()] || '';
}

/** ページ種類の日本語名（エディタ用） */
export const PAGE_LABELS = {
  cover: t('表紙'), contents: t('目次'), day: t('日のはじまり'), photo1: t('写真1枚'), photo2: t('写真2枚'), photo3: t('写真3枚'),
  photo4: t('写真4枚'), photo5: t('写真5枚'), photo6: t('写真6枚'), photo9: t('写真9枚'), journal: t('日記'), route: t('ルート'), summary: t('まとめ'), back: t('裏表紙'),
};
/** 写真ページのレイアウト（枚数ごと） */
export const LAYOUTS = [
  { type: 'photo1', variant: 'framed', count: 1, label: t('1枚・フチあり') },
  { type: 'photo1', variant: 'full', count: 1, label: t('1枚・全面') },
  { type: 'photo2', variant: 'side', count: 2, label: t('2枚・横並び') },
  { type: 'photo2', variant: 'stagger', count: 2, label: t('2枚・ずらし') },
  { type: 'photo3', variant: 'bigTop', count: 3, label: t('3枚・上を大きく') },
  { type: 'photo3', variant: 'tallLeft', count: 3, label: t('3枚・左を縦長') },
  { type: 'photo4', variant: 'grid', count: 4, label: t('4枚・グリッド') },
  { type: 'photo5', variant: 'mosaic', count: 5, label: t('5枚・モザイク') },
  { type: 'photo6', variant: 'mosaic', count: 6, label: t('6枚・モザイク') },
  { type: 'photo9', variant: 'contact', count: 9, label: t('9枚・コンタクトシート') },
];
const PHOTO_TYPES = new Set(['photo1', 'photo2', 'photo3', 'photo4', 'photo5', 'photo6', 'photo9']);
/** 写真の多いページ（モザイク・コンタクトシート）: 1 日の写真が枠に 4 枚ずつでは入りきらないときだけ使う */
const DENSE_MIN = 5;
const isDense = (p) => isPhotoPage(p) && (p.mediaIds?.length || 0) >= DENSE_MIN;
export const isPhotoPage = (p) => PHOTO_TYPES.has(p?.type);
export const photoCountOf = (type) => (PHOTO_TYPES.has(type) ? Number(type.slice(5)) : 0);

const MAX_PAGES = 32;
const MIN_PAGES = 12;
const MAX_DAY_PAGES = 8;
const MAX_PHOTO_PAGES_DAY = 6;
const DUP_MS = 10_000;
const BURST_MAX_SHARE = 0.3; // 連写としてまとめるのは全体の 3 割まで（それ以上は撮影日時が当てにならない）
const OUTSIDE_DAYS = 7; // 旅程の前後この日数までは「出発前」「帰ったあと」に入れる。それより離れた写真は使わない
/** 地名などを並べるときの区切り */
const SEP = { ja: '・', 'zh-Hant': '、', 'zh-Hans': '、' }[lang] || ', '; // i18n-ok

// ---------------- 小さな道具 ----------------
const pad = (n) => String(n).padStart(2, '0');
function ymdOf(d) { const t = new Date(d); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; }
const tms = (m) => { const t = Date.parse(m.takenAt || m.createdAt || ''); return Number.isFinite(t) ? t : 0; };
const dayNum = (s) => Math.round(Date.parse(s + 'T00:00:00') / 864e5);
function shortDate(s) { return fmtDate(s + 'T00:00:00', 'short'); }
function tripDayList(trip) {
  if (!trip?.startDate) return [];
  const out = [];
  const end = new Date((trip.endDate || trip.startDate) + 'T00:00:00');
  for (let d = new Date(trip.startDate + 'T00:00:00'); d <= end && out.length < 60; d.setDate(d.getDate() + 1)) out.push(ymdOf(d));
  return out;
}
/** 縦横比（不明なら 4:3 の横長とみなす） */
const ratio = (m) => (m?.width > 0 && m?.height > 0 ? m.width / m.height : 4 / 3);
const isPortrait = (m) => ratio(m) < 0.9;
const isLandscape = (m) => ratio(m) > 1.15;
const pixels = (m) => (m?.width || 0) * (m?.height || 0);
const uniq = (arr) => [...new Set(arr.filter(Boolean))];

/** 写真ページの共通の形 */
function photoPage(type, variant, list, extra = {}, mk = dbUid) {
  return { id: mk(), type, variant, mediaIds: list.map((m) => m.id), focus: {}, captions: captionsOf(list), ...extra };
}
function captionsOf(list) {
  const o = {};
  for (const m of list) if (m?.caption?.trim()) o[m.id] = m.caption.trim();
  return o;
}

// ---------------- 写真の下ごしらえ ----------------
/** 10 秒以内の連写をまとめる（各まとまりからお気に入り > 解像度の高いもの） */
export function dedupeBursts(list, gap = DUP_MS) {
  const out = [];
  let group = [];
  const flush = () => {
    if (!group.length) return;
    out.push(group.reduce((b, m) => ((m.favorite ? 1 : 0) - (b.favorite ? 1 : 0) || pixels(m) - pixels(b)) > 0 ? m : b, group[0]));
    group = [];
  };
  for (const m of list) {
    const prev = group.at(-1);
    if (prev && tms(m) - tms(prev) > gap) flush();
    group.push(m);
  }
  flush();
  // 3 割以上が「連写」になるのは、撮影日時が読めず取り込んだ時刻がそろっているとき。そのときはまとめない
  if (list.length - out.length > list.length * BURST_MAX_SHARE) return list.slice();
  return out;
}

/** k 枚を選ぶ: お気に入りを優先し、残りは時間的に均等に。戻り値は撮影順 */
export function sampleEven(list, k) {
  if (k >= list.length) return list.slice();
  if (k <= 0) return [];
  const chosen = new Set();
  const favs = list.filter((m) => m.favorite);
  if (favs.length >= k) {
    const step = favs.length / k;
    for (let i = 0; i < k; i++) chosen.add(favs[Math.floor(i * step + step / 2)]);
  } else {
    favs.forEach((m) => chosen.add(m));
    const rest = list.filter((m) => !chosen.has(m));
    const need = k - chosen.size;
    const step = rest.length / need;
    for (let i = 0; i < need; i++) chosen.add(rest[Math.floor(i * step + step / 2)]);
  }
  return list.filter((m) => chosen.has(m));
}

/** 表紙向きの点数 */
function coverScore(m, t0, t1, trip) {
  let s = 0;
  if (m.favorite) s += 3;
  if (trip?.coverMediaId === m.id) s += 4; // アルバムで「カバーに設定」した写真
  const r = ratio(m);
  if (r <= 1.05) s += 2; else if (r <= 1.4) s += 0.5; // 4:5 に収まりやすい縦・正方形
  if (m.width >= 1080 && m.height >= 1350) s += 1.5; else if (Math.max(m.width || 0, m.height || 0) >= 1350) s += 0.75;
  if (t1 > t0) s += 1 - Math.abs((tms(m) - t0) / (t1 - t0) - 0.5) * 2; // 旅の中盤ほど少し高く
  if (m.caption?.trim()) s += 0.3;
  return s;
}
/** その日の扉に使う写真の点数 */
function openerScore(m) {
  return (m.favorite ? 3 : 0) + (isPortrait(m) ? 1.5 : ratio(m) <= 1.05 ? 1 : 0) + (Math.min(m.width || 0, m.height || 0) >= 1080 ? 0.5 : 0) + (m.caption?.trim() ? 0.3 : 0);
}

// ---------------- 日ごとの振り分け ----------------
/**
 * 写真を日に振り分ける。旅程があれば旅程の各日 + 出発前 / 帰ったあと（前後 7 日まで）。
 * 旅程が無い、または旅程内の写真が半分未満なら撮影日ごとにまとめる。
 * @returns {{ key, date, label, index, photos[] }[]}
 */
export function groupDays(photos, trip, useTrip = checkPhotoDates({ trip, media: photos }).useTrip, loose = false) {
  const days = tripDayList(trip);
  const byDate = () => {
    // 撮影日ごと。「n日目」は最初の撮影日から数える（写真の無い日があっても日付と食い違わない）
    const map = new Map();
    for (const m of photos) { const d = ymdOf(tms(m)); if (!map.has(d)) map.set(d, []); map.get(d).push(m); }
    const keys = [...map.keys()].sort();
    const base = keys.length ? dayNum(keys[0]) : 0;
    return keys.map((d) => { const i = dayNum(d) - base + 1; return { key: d, date: d, label: t('{n}日目', { n: i }), index: i, photos: map.get(d) }; });
  };
  if (!useTrip) return byDate();
  const first = dayNum(days[0]), last = dayNum(days.at(-1));
  const out = days.map((d, i) => ({ key: d, date: d, label: t('{n}日目', { n: i + 1 }), index: i + 1, photos: [] }));
  const before = { key: 'before', date: '', label: t('出発前'), index: null, photos: [] };
  const after = { key: 'after', date: '', label: t('帰ったあと'), index: null, photos: [] };
  const stray = []; // 撮影日時が当てにならず、旅の日に入らない写真
  for (const m of photos) {
    const d = ymdOf(tms(m)), n = dayNum(d);
    if (loose && (n < first || n > last)) stray.push(m);
    else if (n < first) { if (first - n <= OUTSIDE_DAYS) before.photos.push(m); }
    else if (n > last) { if (n - last <= OUTSIDE_DAYS) after.photos.push(m); }
    else out[n - first].photos.push(m);
  }
  // 並び順のまま旅の日数で等分する（1 日の旅なら全部その日）
  stray.forEach((m, i) => out[Math.min(out.length - 1, Math.floor((i * out.length) / stray.length))].photos.push(m));
  before.date = before.photos[0] ? ymdOf(tms(before.photos[0])) : '';
  after.date = after.photos[0] ? ymdOf(tms(after.photos[0])) : '';
  return [before.photos.length ? before : null, ...out, after.photos.length ? after : null].filter(Boolean);
}

/** 合計 total を重みに比例して配分（各日 min 以上 max 以下） */
function allocate(weights, total, min, maxes) {
  const n = weights.length;
  const out = weights.map((_, i) => Math.min(min, maxes[i]));
  let left = total - out.reduce((a, b) => a + b, 0);
  while (left > 0) {
    let best = -1, bestNeed = -Infinity;
    for (let i = 0; i < n; i++) {
      if (out[i] >= maxes[i]) continue;
      const need = weights[i] / (out[i] + 1);
      if (need > bestNeed) { bestNeed = need; best = i; }
    }
    if (best < 0) break;
    out[best]++; left--;
  }
  return out;
}

// ---------------- 1 日分の写真ページ ----------------
/**
 * 写真を写真ページに割り付ける（撮影順のまま）。直前までのページ history を見てルールを守る。
 * rest: 休みページを差し込む関数（() => page | null）。
 * fill: 枠をできるだけ埋める（ページ数を指定したとき）。写真が少なめなら 1 枚ずつのページを増やす
 * dense: 写真の多いページの枚数（例 [9, 6]）。枠の中ほどに等間隔で置く
 * 戻り値: { pages, leftover }（leftover = 入りきらなかった枚数）
 */
function layoutPhotos(photos, slots, history, takeRest, mk, offset = 0, fill = false, dense = [], keepAll = false) {
  // 写真の多いページの位置: ふだんは日の中に均等に。全部載せるとき（keepAll）は日の最初から均等に
  const denseAt = new Map(dense.map((size, k) => [keepAll ? Math.floor((k * slots) / dense.length) : Math.max(1, Math.floor(((k + 1) * slots) / (dense.length + 1))), size]));
  const lists = new Map(); // page → 載せた写真（くっつけ直し用）
  const pages = [];
  let i = 0;
  const all = () => history.concat(pages);
  // 直近の写真の枚数（写真の多いページは数えない。その次は必ず休みページか 1 枚のページになる）
  const recentPhotos = (k) => all().slice(-k).reduce((s, p) => s + (isDense(p) ? 0 : p.mediaIds?.length || 0), 0);
  const lastFull = () => { const a = all(); for (let j = a.length - 1; j >= 0; j--) if (isFullBleed(a[j])) return a.length - j; return Infinity; };
  let used = 0;
  const waiting = []; // 置けなかった写真の多いページ（直前が多いページだったとき）は次の枠へ回す
  while (i < photos.length && used < slots) {
    const prev = all().at(-1);
    // 写真が多いページの次は休みページ
    if (prev && (prev.mediaIds?.length || 0) >= 3 && isPhotoPage(prev)) {
      const r = takeRest();
      if (r) { pages.push(r); continue; }
    }
    const remain = photos.length - i, slotsLeft = slots - used;
    // 写真の多いページ（直前が多いページでないとき）
    if (denseAt.has(used) && !waiting.includes(used)) waiting.push(used);
    const big = waiting.length ? denseAt.get(waiting[0]) : 0;
    if (big && remain >= DENSE_MIN && !(prev && (prev.mediaIds?.length || 0) >= 3 && isPhotoPage(prev))) {
      waiting.shift();
      const k = Math.min(big, remain) >= 9 ? 9 : Math.min(6, remain);
      const list = photos.slice(i, i + k);
      const pg = pickLayout(list, false, mk);
      pages.push(pg); lists.set(pg, list);
      i += k; used++;
      continue;
    }
    let n = Math.ceil(remain / slotsLeft);
    // 変化をつける: 平均 2.5 枚前後なら 1・2・3 を混ぜる
    if (remain / slotsLeft <= 2.6 && slotsLeft > 1 && !(fill && remain / slotsLeft < 1.9)) n = [2, 1, 3, 2, 1][(used + offset) % 5];
    n = Math.max(1, Math.min(4, n, remain));
    // 休みページが無いときは 1 枚（自分で選んだ写真を全部載せるときは 2 枚まで）
    if (prev && (prev.mediaIds?.length || 0) >= 3 && isPhotoPage(prev)) n = keepAll ? Math.min(2, n) : 1;
    n = Math.min(n, Math.max(1, 10 - recentPhotos(3)));
    if (prev && prev.type === 'photo' + n) {
      const alt = [n - 1, n + 1].filter((x) => x >= 1 && x <= 4 && x <= remain && (x < 3 || !(prev.mediaIds?.length >= 3)) && x <= 10 - recentPhotos(3));
      if (alt.length) n = alt[0];
      else {
        const r = takeRest();
        if (r) { pages.push(r); continue; }
        // 休みページも無い: 直前の写真ページ（この日のもの）にくっつける
        const before = all().at(-2);
        const beforeHeavy = isPhotoPage(before) && before.mediaIds.length >= 3; // くっつけると休みページでなくなる
        if (lists.has(prev) && !beforeHeavy && prev.mediaIds.length + n <= 4 && before?.type !== 'photo' + (prev.mediaIds.length + n)) {
          const merged = [...lists.get(prev), ...photos.slice(i, i + n)];
          const np = pickLayout(merged, false, mk);
          np.id = prev.id;
          pages[pages.length - 1] = np; lists.set(np, merged);
          i += n; continue;
        }
        i += n; continue; // どうしても続いてしまうときは、この写真を載せない
      }
    }
    const list = photos.slice(i, i + n);
    const pg = pickLayout(list, lastFull() >= 4, mk);
    pages.push(pg); lists.set(pg, list);
    i += n; used++;
  }
  return { pages, leftover: photos.length - i };
}

/** 全面写真のページ: 写真付きの日の扉・全面の写真 1 枚 */
const isFullBleed = (p) => (p?.type === 'day' && p.mediaIds?.length > 0) || (p?.type === 'photo1' && p.variant === 'full');

/** 枚数と向きでレイアウトを決める */
function pickLayout(list, fullOk, mk) {
  const n = list.length;
  if (n === 1) {
    const m = list[0];
    const full = fullOk && (isPortrait(m) || ratio(m) <= 1.05 || m.favorite);
    return photoPage('photo1', full ? 'full' : 'framed', list, {}, mk);
  }
  if (n === 2) return photoPage('photo2', list.every(isPortrait) ? 'side' : 'stagger', list, {}, mk);
  if (n === 3) {
    const land = list.filter(isLandscape).length;
    if (land >= 2) {
      // いちばん横長を上の大きな枠へ
      const big = list.reduce((b, m) => (ratio(m) > ratio(b) ? m : b), list[0]);
      return photoPage('photo3', 'bigTop', [big, ...list.filter((m) => m !== big)], {}, mk);
    }
    const tall = list.reduce((b, m) => (ratio(m) < ratio(b) ? m : b), list[0]);
    return photoPage('photo3', 'tallLeft', [tall, ...list.filter((m) => m !== tall)], {}, mk);
  }
  if (n === 4) return photoPage('photo4', 'grid', list, {}, mk);
  if (n >= 9) return photoPage('photo9', 'contact', list.slice(0, 9), {}, mk);
  return photoPage(n === 5 ? 'photo5' : 'photo6', 'mosaic', list.slice(0, 6), {}, mk);
}

// ---------------- 本体 ----------------
/**
 * @param {{ trip, media, plans, entries, expenses, uid?, pages? }} input  pages: ページ数の指定（無ければおまかせ = 写真の量に合わせて 12〜32）。
 *   指定したときはその数を超えず、写真が足りればその数に近づける（写真が少なければ少なくなる）
 * @returns {object[]} pages
 */
export function planBook({ trip = {}, media = [], plans = [], entries = [], expenses = [], uid = dbUid, pages: wanted = null, keepAll = false } = {}) {
  const mk = uid;
  const maxPages = wanted ? Math.max(PAGE_CHOICES[0], Math.min(MAX_PAGES, wanted)) : MAX_PAGES;
  const images = media.filter((m) => m && m.type === 'image' && (m.blob || m.thumb)).sort((a, b) => tms(a) - tms(b));
  const photos = keepAll ? images : dedupeBursts(images); // keepAll: 自分で選んだ写真は連写としてまとめない
  const t0 = photos.length ? tms(photos[0]) : 0, t1 = photos.length ? tms(photos.at(-1)) : 0;

  // 表紙
  const cover = photos.slice().sort((a, b) => coverScore(b, t0, t1, trip) - coverScore(a, t0, t1, trip))[0] || null;
  const reuseCover = keepAll || photos.length <= 12; // 写真が少ないとき・自分で選んだときは表紙の写真も中で使う
  // 日付の出どころは 1 つ: 旅程が写真に合っていれば旅程、合っていなければ写真の撮影日
  const dates = checkPhotoDates({ trip, media: images });
  const groups = groupDays(photos, trip, dates.useTrip, dates.loose);
  const tripDays = dates.useTrip ? tripDayList(trip) : [];
  const range = dates.range; // 表紙・裏表紙に表示する期間（描画側は meta.dateRange を優先する）

  // 日ごとの予定・日記（g.dates に含まれる日のもの）
  const outside = (g) => g.key === 'before' || g.key === 'after';
  const plansOf = (g) => (outside(g) ? [] : plans.filter((p) => g.dates.includes(p.date))
    .sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.time || '99').localeCompare(b.time || '99') || (a.order || 0) - (b.order || 0)));
  const entriesOf = (g) => {
    if (g.key === 'before') return entries.filter((e) => tripDays[0] && ymdOf(e.datetime) < tripDays[0]);
    if (g.key === 'after') return entries.filter((e) => tripDays.length && ymdOf(e.datetime) > tripDays.at(-1));
    return entries.filter((e) => g.dates.includes(ymdOf(e.datetime)));
  };
  for (const g of groups) g.dates = g.date && !outside(g) ? [g.date] : [];
  // 写真は無くても、日記のある旅程の日は入れる
  for (const g of groups) g.hasText = entriesOf(g).some((e) => e.text?.trim());
  let usedGroups = groups.filter((g) => g.photos.length || g.hasText);
  // 出発前・帰ったあとの写真が少ないときは、扉を作らず最初・最後の日に入れる
  for (const key of ['before', 'after']) {
    const j = usedGroups.findIndex((g) => g.key === key);
    if (j < 0 || usedGroups.length < 2 || usedGroups[j].photos.length >= 3) continue;
    const [g] = usedGroups.splice(j, 1);
    const to = key === 'before' ? usedGroups[0] : usedGroups.at(-1);
    to.photos = key === 'before' ? [...g.photos, ...to.photos] : [...to.photos, ...g.photos];
  }
  // 日数が多い旅は、続く数日を 1 つの章にまとめる（1 章 3 ページ以上を確保）
  const MAX_CHAPTERS = Math.floor((maxPages - 4) / 3);
  if (usedGroups.length > MAX_CHAPTERS) {
    const k = Math.ceil(usedGroups.length / MAX_CHAPTERS);
    const merged = [];
    for (let j = 0; j < usedGroups.length; j += k) {
      const part = usedGroups.slice(j, j + k);
      const a = part[0], z = part.at(-1);
      const range = a.index && z.index && a !== z ? t('{a}〜{b}日目', { a: a.index, b: z.index }) : part.map((g) => g.label).join(SEP);
      merged.push({
        key: a.key, date: a.date, dates: part.flatMap((g) => g.dates), index: a.index, label: part.length > 1 ? range : a.label,
        photos: part.flatMap((g) => g.photos), hasText: part.some((g) => g.hasText),
      });
    }
    usedGroups = merged;
  }

  // ページ数の配分
  const withContents = usedGroups.length > 1; // 章が 1 つ（1 日だけの旅など）なら目次は要らない
  const fixed = withContents ? 4 : 3; // 表紙・目次・まとめ・裏表紙
  // ページ数を指定したときは 1 日あたりの上限を外し、写真 1 枚ずつのページまで広げられるようにする
  const dayCap = wanted ? maxPages - fixed : MAX_DAY_PAGES;
  const photoCap = wanted ? dayCap : MAX_PHOTO_PAGES_DAY;
  const info = usedGroups.map((g) => {
    const dayPhotos = g.photos.filter((m) => reuseCover || m !== cover || g.photos.length === 1);
    const ps = plansOf(g), es = entriesOf(g);
    const bestEntry = pickEntry(es);
    const route = ps.length >= 2;
    const k = Math.max(0, dayPhotos.length - 1);
    const want = k <= 3 ? k : Math.min(MAX_PHOTO_PAGES_DAY, Math.max(3, Math.ceil(k / 2.5)));
    const extra = (route ? 1 : 0) + (bestEntry ? 1 : 0);
    const desired = Math.min(MAX_DAY_PAGES, 1 + want + extra);
    const most = Math.min(dayCap, 1 + Math.min(photoCap, k) + extra); // 写真 1 枚ずつにしたときのページ数
    return { g, dayPhotos, ps, es, bestEntry, route, desired, most };
  });
  const room = maxPages - fixed;
  let budgets = info.map((x) => x.desired);
  if (wanted) {
    // 指定のページ数になるよう、写真の多い日から広げる（写真が足りなければ指定より少なくなる）
    while (info.length > room) {
      const j = info.reduce((b, x, idx) => (x.dayPhotos.length < info[b].dayPhotos.length ? idx : b), 0);
      info.splice(j, 1);
    }
    budgets = allocate(info.map((x) => x.dayPhotos.length + 1), room, 1, info.map((x) => x.most));
  } else if (budgets.reduce((s, b) => s + b, 0) > room) {
    // 日数が多すぎるときは写真の少ない日を外す
    while (info.length > room) {
      const j = info.reduce((b, x, idx) => (x.dayPhotos.length < info[b].dayPhotos.length ? idx : b), 0);
      info.splice(j, 1);
    }
    budgets = allocate(info.map((x) => x.desired + x.dayPhotos.length / 4), room, Math.min(3, Math.floor(room / info.length)), info.map((x) => x.desired));
  }

  const pages = [];
  const coverPage = {
    id: mk(), type: 'cover', mediaIds: cover ? [cover.id] : [], focus: {}, captions: cover ? captionsOf([cover]) : {},
    title: trip.title || t('旅の思い出'), subtitle: trip.destination || '', // subtitle = 地名（日付は描画側が旅程から出す）
    meta: { place: trip.destination || '', dateRange: range },
  };
  pages.push(coverPage);
  // 目次（title が空なら描画側の標準 = 旅のタイトル）
  if (withContents) pages.push({ id: mk(), type: 'contents', mediaIds: [], focus: {}, captions: {}, items: [] });

  info.forEach((x, di) => {
    const { g, ps, es, bestEntry } = x;
    let budget = budgets[di];
    // 扉
    const pool = x.dayPhotos.slice();
    // 前の全面写真が近い（前の日が短い）ときは、扉を写真なしの章タイトルにする
    let sinceFull = Infinity;
    for (let j = pages.length - 1; j >= 0; j--) if (isFullBleed(pages[j])) { sinceFull = pages.length - j; break; }
    const opener = sinceFull < 4 ? null : pool.slice().sort((a, b) => openerScore(b) - openerScore(a))[0] || null;
    // 地名は観光・食事などを優先（移動・宿泊の駅やホテルは最後に）
    const sights = ps.filter((p) => !['移動', '宿泊'].includes(p.category)); // i18n-ok（保存データのカテゴリ）
    const placeNames = uniq([...sights.map((p) => p.place || p.title), ...es.map((e) => e.place), ...ps.map((p) => p.place || p.title)]).slice(0, 3);
    // 地名が無い日の見出し: 1 日だけの旅・最初の日は旅先 → よく出るタグ・キャプション → 空（「n日目」は描画側の DAY n と重なるので使わない）
    const fallbackTitle = () => {
      if (trip.destination && (info.length === 1 || di === 0)) return trip.destination;
      return mostCommon(g.photos.flatMap((m) => m.tags || []), 1) || mostCommon(g.photos.map((m) => m.caption?.trim()), 2) || '';
    };
    const openerPage = {
      id: mk(), type: 'day', day: g.date || undefined, dayIndex: g.index || undefined,
      mediaIds: opener ? [opener.id] : [], focus: {}, captions: opener ? captionsOf([opener]) : {},
      // DAY n と日付は描画側が出すので、title は地名（出発前・帰ったあとは見出し）
      title: g.index ? (placeNames.join(SEP) || fallbackTitle()) : g.label, subtitle: g.index ? '' : placeNames.join(SEP),
      meta: { place: placeNames[0] || '', label: g.label },
    };
    pages.push(openerPage);
    budget--;
    const rest = pool.filter((m) => m !== opener);

    // 休みページ（ルート・日記）
    const rests = [];
    if (bestEntry && budget >= 2) { rests.push(journalPage(bestEntry, g, images, mk)); budget--; }
    if (x.route && budget >= 2) { rests.push(routePage(ps, g, mk)); budget--; }
    // 写真が無い日は残った枠もルート・日記で使う
    if (!rest.length) {
      if (bestEntry && !rests.some((r) => r.type === 'journal') && budget >= 1) { rests.push(journalPage(bestEntry, g, images, mk)); budget--; }
      if (x.route && !rests.some((r) => r.type === 'route') && budget >= 1) { rests.push(routePage(ps, g, mk)); budget--; }
    }
    const slots = Math.min(photoCap, Math.max(0, budget));
    // ルートは日の最初の写真ページのあとに置きたいので、日記より先に出す
    rests.sort((a, b) => (a.type === 'route' ? -1 : 1) - (b.type === 'route' ? -1 : 1));

    // 載せる枚数を決めて割り付け（入りきらなければ枚数を減らしてやり直す）
    // 4 枚ずつでも入りきらない日は、写真の多いページ（コンタクトシートは章に 1 回・モザイク）で載せる枚数を増やす
    const over = rest.length - slots * 4;
    let dense = over <= 0 || slots < 3 ? [] : over >= 9 && slots >= 5 ? [9, 6] : over >= 6 ? [9] : [6];
    if (keepAll) {
      // 自分で選んだ写真は全部載せる: 平均 2.5 枚で足りない分だけ、写真の多いページを何枚でも使う（9 枚＋次の休み 1 枚で約 5 枚ぶん増える）
      dense = [];
      for (let need = rest.length - slots * 2.5; need > 0 && (dense.length + 1) * 2 <= slots; need -= 5) dense.push(9);
    }
    // 平均 2〜3 枚。詰め込みすぎない（自分で選んだ写真は全部載せる）
    let target = keepAll ? rest.length : Math.min(rest.length, Math.round((slots - dense.length) * 2.4) + dense.reduce((a, b) => a + b, 0));
    const tryLayout = (n, dn) => {
      const restCopy = rests.slice();
      const take = () => restCopy.shift() || null;
      return { ...layoutPhotos(sampleEven(rest, n), slots, pages, take, mk, di, !!wanted, dn, keepAll && dn.length > 0), restCopy, n };
    };
    const filled = (r) => r.pages.filter(isPhotoPage).length;
    let result = { pages: [], leftover: 0, restCopy: rests.slice() };
    let failed = Infinity; // 入りきらなかった枚数のうち最小
    // 自分で選んだ写真: 減らさずに、入りきらなければ写真の多いページを 1 枚ずつ足してやり直す
    if (keepAll) {
      for (let dn = dense; ; dn = [...dn, 9]) {
        const r = tryLayout(rest.length, dn);
        if (!result.n || r.leftover < result.leftover) result = r;
        if (!r.leftover || (dn.length + 1) * 2 > slots) break;
      }
    }
    for (let guard = 0; !keepAll && guard < 40; guard++) {
      result = tryLayout(target, dense);
      if (!result.leftover || target <= 0) break;
      failed = target;
      target -= result.leftover;
    }
    // 写真の多いページがあると 1 回で減らしすぎて枠が余ることがある。枠が余るなら、枠を埋められるうちで
    // いちばん多い枚数を探す（写真の多いページを減らした組み方も試す）
    if (!keepAll && filled(result) < slots && rest.length > result.n) {
      search: for (let dn = dense; ; dn = dn.slice(0, -1)) {
        const top = dn === dense ? failed - 1 : slots * 4 + dn.reduce((a, b) => a + b, 0);
        for (let n = Math.min(top, rest.length); n >= 1; n--) {
          const r = tryLayout(n, dn);
          if (r.leftover || filled(r) <= filled(result)) continue;
          result = r;
          if (filled(r) >= slots) break search;
        }
        if (!dn.length) break;
      }
    }
    rests.length = 0; rests.push(...result.restCopy);
    for (const p of result.pages) { p.day = g.date || undefined; p.dayIndex = g.index || undefined; }
    const from = pages.length;
    pages.push(...result.pages);
    // 残った休みページ（同じ種類が続かないように）
    for (const r of rests) pages.push(r);
    // ルートの写真の小窓: この日の写真から最大 3 枚（使っていない写真を優先・直前のページと重ねない・撮影順）
    const usedIds = new Set(pages.slice(from - 1).flatMap((p) => (p.type === 'route' ? [] : p.mediaIds || [])));
    for (let j = from; j < pages.length; j++) {
      if (pages[j].type !== 'route') continue;
      const prevIds = new Set(pages[j - 1]?.mediaIds || []);
      const pick = [...x.dayPhotos.filter((m) => !usedIds.has(m.id)), ...x.dayPhotos.filter((m) => usedIds.has(m.id))]
        .filter((m) => !prevIds.has(m.id)).slice(0, 3).sort((a, b) => tms(a) - tms(b));
      pages[j].mediaIds = pick.map((m) => m.id); pages[j].captions = captionsOf(pick);
    }
  });

  // まとめ
  const placeSet = uniq(plans.map((p) => (p.place || '').trim()));
  const places = placeSet.length || uniq(entries.map((e) => (e.place || '').trim())).length;
  const total = totalJPY(expenses, trip.currencies || []);
  const members = trip.members?.length || 0;
  const moodCount = {};
  for (const e of entries) { const k = moodKey(e.mood); if (k) moodCount[k] = (moodCount[k] || 0) + 1; }
  const topMood = Object.entries(moodCount).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  const nDays = range ? dayNum(range.end) - dayNum(range.start) + 1 : 0;
  const summaryPhotos = photos.filter((m) => m !== cover).sort((a, b) => coverScore(b, t0, t1, trip) - coverScore(a, t0, t1, trip)).slice(0, 2)
    .sort((a, b) => tms(a) - tms(b));
  pages.push({
    id: mk(), type: 'summary', mediaIds: summaryPhotos.map((m) => m.id), focus: {}, captions: captionsOf(summaryPhotos),
    stats: {
      days: nDays, places, photos: images.length, entries: entries.length, total,
      perPerson: members >= 2 && total ? Math.round(total / members) : null, currency: 'JPY',
      topMoodLabel: MOODS[topMood] || '',
    },
  });
  // 裏表紙: 旅の最後の写真（まとめのページと同じ写真は避ける）。締めのことばは入れない
  const summaryIds = new Set(summaryPhotos.map((m) => m.id));
  const lastPhoto = images.slice().reverse().find((m) => !summaryIds.has(m.id)) || images.at(-1) || null;
  pages.push({
    id: mk(), type: 'back', mediaIds: lastPhoto ? [lastPhoto.id] : [], focus: {}, captions: lastPhoto ? captionsOf([lastPhoto]) : {},
    createdAt: new Date().toISOString(), meta: { dateRange: range },
  });

  fixLoneOpeners(pages);
  fixFullBleed(pages);
  syncContents(pages);
  return pages;
}
/** いちばん多く出てくる値（min 回以上。無ければ ''） */
function mostCommon(list, min = 1) {
  const c = new Map();
  for (const v of list) if (v) c.set(v, (c.get(v) || 0) + 1);
  let best = '', n = 0;
  for (const [v, k] of c) if (k > n) { best = v; n = k; }
  return n >= min ? best : '';
}

/**
 * 写真の撮影日と旅の日付を比べる（アルバムの日付の出どころを決める。book.js の注意表示も同じ判定を使う）
 * - useTrip: 旅程を使う（旅程があり、写真の半分以上が旅程内）
 * - mismatch: 写真があるのに旅程が無い、または写真の半分より多くが旅程外
 * - range: アルバムに表示する期間 {start, end}（'YYYY-MM-DD'）。useTrip なら旅程、そうでなければ撮影日の最初〜最後
 */
/** 撮影日時が当てにならないか: 3 割以上の写真が、前の写真と 10 秒以内（撮影日時が無く、取り込んだ時刻が入っている） */
function looseDates(imgs) {
  if (imgs.length < 5) return false;
  const ts = imgs.map(tms).sort((a, b) => a - b);
  let close = 0;
  for (let i = 1; i < ts.length; i++) if (ts[i] - ts[i - 1] <= DUP_MS) close++;
  return close > imgs.length * BURST_MAX_SHARE;
}
export function checkPhotoDates({ trip = {}, media = [] } = {}) {
  const imgs = media.filter((m) => m && m.type !== 'video' && tms(m));
  const ds = imgs.map((m) => ymdOf(tms(m))).sort();
  const photoStart = ds[0] || '', photoEnd = ds.at(-1) || '';
  const tripStart = trip.startDate || '', tripEnd = trip.endDate || trip.startDate || '';
  const outside = tripStart ? ds.filter((d) => d < tripStart || d > tripEnd).length : ds.length;
  // 撮影日時が当てにならない（取り込んだ時刻がそろっている）ときは、旅程の日付を使う
  const loose = !!tripStart && looseDates(imgs);
  const mismatch = ds.length > 0 && (!tripStart || outside > ds.length / 2) && !loose;
  const useTrip = !!tripStart && !mismatch;
  const range = useTrip ? { start: tripStart, end: tripEnd } : photoStart ? { start: photoStart, end: photoEnd } : null;
  return { mismatch, useTrip, loose, noDates: !tripStart, photoStart, photoEnd, tripStart, tripEnd, outside, total: ds.length, range };
}

/**
 * 自分で選んだ写真だけで作る。選んだ写真は全部載せ（連写のまとめ・間引きをしない）、ページ数は枚数から決める
 * @returns {{ pages: object[], missing: number }} missing: 32 ページに入りきらず載らない枚数
 */
export function planPicked({ picked = [], media = [], ...input } = {}) {
  const set = new Set(picked);
  const chosen = media.filter((m) => m && set.has(m.id));
  const ids = new Set(chosen.filter((m) => m.type === 'image' && (m.blob || m.thumb)).map((m) => m.id));
  const missingOf = (pages) => {
    const shown = new Set(pages.filter((p) => p.type !== 'route').flatMap((p) => p.mediaIds || []));
    let n = 0; for (const id of ids) if (!shown.has(id)) n++;
    return n;
  };
  // 1 ページ平均 2.6 枚＋表紙・扉など から始めて、全部入るまでページを増やす
  let best = null;
  for (let p = Math.min(MAX_PAGES, Math.max(PAGE_CHOICES[0], Math.ceil(ids.size / 2.6) + 6)); p <= MAX_PAGES; p++) {
    const pages = planBook({ ...input, media: chosen, pages: p, keepAll: true });
    const missing = missingOf(pages);
    if (!best || missing < best.missing) best = { pages, missing };
    if (!missing) break;
  }
  return best;
}

/** ページ数の目安（写真が少ない旅は下回ることがある） */
export const PAGE_RANGE = { min: MIN_PAGES, max: MAX_PAGES };
/** 作成画面で選べるページ数（null = おまかせ） */
export const PAGE_CHOICES = [12, 16, 24, 32];

/** いちばん良い日記: 文章の長さ + 気分 + 写真付き */
function pickEntry(es) {
  const withText = es.filter((e) => e.text?.trim());
  if (!withText.length) return null;
  const score = (e) => Math.min(120, [...e.text.trim()].length) / 40 + (['best', 'wow'].includes(moodKey(e.mood)) ? 1 : moodKey(e.mood) ? 0.5 : 0) + (e.mediaIds?.length ? 0.5 : 0);
  return withText.reduce((b, e) => (score(e) > score(b) ? e : b), withText[0]);
}
function journalPage(e, g, images, mk) {
  const ids = new Set(images.map((m) => m.id));
  const photo = (e.mediaIds || []).find((id) => ids.has(id));
  const dt = new Date(e.datetime);
  const mood = moodKey(e.mood);
  const m = photo ? images.find((x) => x.id === photo) : null;
  return {
    id: mk(), type: 'journal', day: g.date || undefined, dayIndex: g.index || undefined,
    mediaIds: photo ? [photo] : [], focus: {}, captions: m ? captionsOf([m]) : {},
    text: e.text.trim(),
    meta: { time: Number.isFinite(dt.getTime()) ? `${pad(dt.getHours())}:${pad(dt.getMinutes())}` : '', place: e.place || '', mood, moodLabel: MOODS[mood] || '' },
  };
}
function routePage(ps, g, mk) {
  return {
    id: mk(), type: 'route', day: g.date || undefined, dayIndex: g.index || undefined, mediaIds: [], focus: {}, captions: {},
    items: ps.slice(0, 8).map((p) => ({ time: p.time || '', title: p.title || '', place: p.place || '', category: p.category || '' })),
  };
}

/** 扉しかない日（写真 1 枚だけで予定・日記なし）が次の扉と続いたら、扉をやめて写真 1 枚のページにする */
function fixLoneOpeners(pages) {
  for (let i = pages.length - 2; i >= 0; i--) {
    const p = pages[i];
    if (p.type !== 'day' || pages[i + 1].type !== 'day') continue;
    if (!p.mediaIds.length || pages[i - 1]?.type === 'photo1') { pages.splice(i, 1); continue; }
    pages[i] = { id: p.id, type: 'photo1', variant: 'framed', day: p.day, dayIndex: p.dayIndex, mediaIds: p.mediaIds, focus: {}, captions: p.captions || {} };
  }
}

/** 全面写真（全面の写真 1 枚・日の扉）が 4 ページ以内に続いたら、写真 1 枚はフチありに */
function fixFullBleed(pages) {
  let last = -Infinity;
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    if (!isFullBleed(p)) continue;
    if (p.type === 'photo1') {
      const next = pages.slice(i + 1, i + 4).some(isFullBleed);
      if (i - last < 4 || next) { p.variant = 'framed'; continue; }
    }
    last = i;
  }
}

/** 目次のページ番号を今の並びに合わせる（ページを動かした・消したあとに呼ぶ） */
export function syncContents(pages) {
  const contents = pages.find((p) => p.type === 'contents');
  if (!contents) return pages;
  const items = [];
  pages.forEach((p, i) => {
    if (p.type !== 'day') return;
    const old = (contents.items || []).find((it) => it.pageId === p.id);
    items.push({
      title: p.meta?.label && p.day ? `${p.meta.label} ${shortDate(p.day)}` : (p.meta?.label || p.title || ''),
      place: (p.dayIndex ? p.title : p.subtitle) || old?.place || '', page: i + 1, pageId: p.id,
    });
  });
  contents.items = items;
  return pages;
}

// ---------------- エディタ用 ----------------
/** そのページで選べるレイアウト（写真ページのみ）。count > 今の枚数のものは写真の追加が必要（needs） */
export function pageTypesFor(page) {
  if (!isPhotoPage(page)) return [];
  const n = page.mediaIds?.length || 0;
  return LAYOUTS.map((l) => ({ ...l, current: l.type === page.type && l.variant === page.variant, needs: Math.max(0, l.count - n) }));
}

/**
 * レイアウトを変えた新しいページを返す（id はそのまま）。
 * 枚数が減るときは後ろの写真を外し、増えるときは fill（候補の mediaId）から足す。
 */
export function relayout(page, newType, newVariant, { fill = [] } = {}) {
  const count = photoCountOf(newType);
  if (!count) return { ...page };
  const ids = (page.mediaIds || []).slice(0, count);
  for (const id of fill) { if (ids.length >= count) break; if (!ids.includes(id)) ids.push(id); }
  const variant = newVariant || LAYOUTS.find((l) => l.type === newType)?.variant;
  const keep = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => ids.includes(k)));
  return { ...page, type: newType, variant, mediaIds: ids, focus: keep(page.focus), captions: keep(page.captions) };
}

/** 写真ページを 1 つ作る（「ページを追加」用） */
export function newPhotoPage(mediaList, near = {}, uid = dbUid) {
  const list = mediaList.slice(0, 4);
  const page = list.length ? pickLayout(list, false, uid) : { id: uid(), type: 'photo1', variant: 'framed', mediaIds: [], focus: {}, captions: {} };
  if (near.day) page.day = near.day;
  if (near.dayIndex) page.dayIndex = near.dayIndex;
  return page;
}

/** ルールの点検（テスト・確認用）。違反の説明の配列を返す */
export function auditBook(pages, { wanted = null, keepAll = false } = {}) {
  const out = [];
  const n = (p) => p.mediaIds?.length || 0;
  // 写真の密度に数えるのは写真ページ・扉・日記（ルート・まとめ・裏表紙の小さな写真は数えない）
  const dn = (p) => (isPhotoPage(p) || p.type === 'day' || p.type === 'journal' ? n(p) : 0);
  if (pages.length > MAX_PAGES) out.push(`ページ数 ${pages.length} > ${MAX_PAGES}`); // i18n-ok（点検用・画面に出ない）
  if (pages[0]?.type !== 'cover') out.push('先頭が表紙でない'); // i18n-ok（点検用・画面に出ない）
  const chapters = pages.filter((p) => p.type === 'day').length;
  if (chapters > 1 && pages[1]?.type !== 'contents') out.push('2 ページ目が目次でない'); // i18n-ok（点検用・画面に出ない）
  if (chapters <= 1 && pages.some((p) => p.type === 'contents')) out.push('章が 1 つなのに目次がある'); // i18n-ok（点検用・画面に出ない）
  if (pages.at(-2)?.type !== 'summary' || pages.at(-1)?.type !== 'back') out.push('最後がまとめ → 裏表紙でない'); // i18n-ok（点検用・画面に出ない）
  let lastFull = -Infinity, lastFullType = '';
  const perDay = {};
  pages.forEach((p, i) => {
    if (i && pages[i - 1].type === p.type) out.push(`${i + 1}: 同じ種類が連続 (${p.type})`); // i18n-ok（点検用・画面に出ない）
    if (i >= 3) { const w = pages.slice(i - 3, i + 1); const s = w.reduce((a, q) => a + dn(q), 0); if (s > 10 && !w.some(isDense)) out.push(`${i - 2}-${i + 1}: 4 ページで写真 ${s} 枚`); } // i18n-ok（点検用・画面に出ない）
    if (isFullBleed(p)) {
      if (i - lastFull < 4) out.push(`${i + 1}: 全面写真が近すぎる（${i - lastFull} ページ差${p.type === 'day' && lastFullType === 'day' ? '・扉どうし＝短い日' : ''}）`); // i18n-ok（点検用・画面に出ない）
      lastFull = i; lastFullType = p.type;
    }
    // 自分で選んだ写真を全部載せるとき（keepAll）は、多いページの次に 2 枚のページも認める
    if (i && isPhotoPage(pages[i - 1]) && n(pages[i - 1]) >= 3 && !(keepAll && p.type === 'photo2') && !(p.type === 'photo1' || p.type === 'journal' || p.type === 'route' || p.type === 'day' || p.type === 'summary'))
      out.push(`${i + 1}: 写真の多いページの次が休みページでない (${p.type})`); // i18n-ok（点検用・画面に出ない）
    if (isPhotoPage(p) && n(p) !== photoCountOf(p.type)) out.push(`${i + 1}: 枚数とレイアウトが合わない`); // i18n-ok（点検用・画面に出ない）
    const key = p.day || (p.type === 'day' ? p.title : null);
    if (key && !['cover', 'contents', 'summary', 'back'].includes(p.type)) perDay[key] = (perDay[key] || 0) + 1;
  });
  if (!wanted) for (const [k, c] of Object.entries(perDay)) if (c > MAX_DAY_PAGES) out.push(`${k}: 1 日 ${c} ページ`); // i18n-ok（点検用・画面に出ない）
  return out;
}
