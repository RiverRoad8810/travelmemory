// IndexedDB データ層（全機能共通）
// ストア一覧:
//   trips    {id, title, destination, startDate, endDate, budget, notes, coverMediaId, createdAt,
//             members:[{id,name,color}], currencies:[{code,rate}]}   ← members/currencies はお金タブ用（v2）
//   expenses {id, tripId, date, title, amount, currency, payerId, splitWith:[memberId], category, memo, createdAt}（v2）
//   plans    {id, tripId, date, time, title, place, category, cost, memo, done, order}
//   packing  {id, tripId, text, checked, order}
//   entries  {id, tripId, datetime, text, place, mood, mediaIds:[]}
//   media    {id, tripId, type:'image'|'video', blob, thumb, name, mime, takenAt, caption, favorite, tags:[], duration, width, height, createdAt}
//   vlogs    {id, tripId, title, clips:[...（kind:'text' のテキストカードあり）], bgm, bgmBuiltin, bgmSeconds, settings:{style}, auto, createdAt, updatedAt}
//   shows    {id, tripId, title, mediaIds:[], settings:{}, createdAt}
//   books    {id, tripId, title, theme:'film'|'magazine'|'pop', pages:[...], createdAt, updatedAt}（v3・旅アルバム。pages の形は js/views/book/plan.js）

import { readExifDate } from './exif.js';
import { toast } from './ui.js';
import { t } from './i18n.js';

/** 1 ファイルの上限（端末の容量を守るため）。動画は約 5 分の HD まで */
export const MAX_VIDEO_BYTES = 500 * 1048576;
export const MAX_IMAGE_BYTES = 50 * 1048576;

const DB_NAME = 'travelmemory';
const DB_VERSION = 3; // v2: expenses / v3: books を追加（既存データはそのまま。足りないストアだけ作る）
export const STORES = ['trips', 'plans', 'packing', 'entries', 'media', 'vlogs', 'shows', 'expenses', 'books'];

let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) {
          const s = db.createObjectStore(name, { keyPath: 'id' });
          if (name !== 'trips') s.createIndex('tripId', 'tripId', { unique: false });
        }
      }
    };
    req.onsuccess = () => {
      const conn = req.result;
      // 新しい版のアプリが別タブで開かれたら、こちらは接続を閉じて更新を通す（古いタブは再読み込みを促す）
      conn.onversionchange = () => {
        conn.close(); dbPromise = null;
        toast(t('アプリが更新されました。画面を再読み込みしてください'), 8000);
      };
      resolve(conn);
    };
    req.onblocked = () => toast(t('アプリを更新しています。ほかのタブで開いている TravelMemory を閉じてください'), 8000);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(store, mode = 'readonly') {
  const db = await open();
  return db.transaction(store, mode).objectStore(store);
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export const db = {
  async get(store, id) { return wrap((await tx(store)).get(id)); },
  async getAll(store) { return wrap((await tx(store)).getAll()); },
  /** tripId で絞り込み取得 */
  async byTrip(store, tripId) {
    return wrap((await tx(store)).index('tripId').getAll(tripId));
  },
  /** 追加/更新。id が無ければ採番。保存したオブジェクトを返す */
  async put(store, obj) {
    if (!obj.id) obj.id = uid();
    await wrap((await tx(store, 'readwrite')).put(obj));
    emit(store, obj);
    return obj;
  },
  async delete(store, id) {
    await wrap((await tx(store, 'readwrite')).delete(id));
    emit(store, { id, deleted: true });
  },
  /** 旅行とその関連データをすべて削除 */
  async deleteTrip(tripId) {
    for (const s of STORES) {
      if (s === 'trips') continue;
      const items = await this.byTrip(s, tripId);
      const store = await tx(s, 'readwrite');
      for (const it of items) store.delete(it.id);
    }
    await this.delete('trips', tripId);
    revokeAll();
  },
};

// ---- 変更通知（他ビューの再描画用） ----
const listeners = new Set();
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit(store, obj) { for (const fn of listeners) { try { fn(store, obj); } catch (e) { console.error(e); } } }

// ---- メディア ----
const urlCache = new Map(); // key: `${id}:${kind}` -> objectURL

/** メディアの表示用 URL（kind: 'full' | 'thumb'）。キャッシュされる */
export function mediaURL(media, kind = 'full') {
  if (!media) return '';
  const key = `${media.id}:${kind}`;
  if (!urlCache.has(key)) {
    const blob = kind === 'thumb' ? (media.thumb || media.blob) : media.blob;
    if (!blob) return '';
    urlCache.set(key, URL.createObjectURL(blob));
  }
  return urlCache.get(key);
}
function revokeAll() { for (const u of urlCache.values()) URL.revokeObjectURL(u); urlCache.clear(); }

/** File 群を取り込み media として保存（サムネイル・尺・撮影日時を付与）。保存済み media 配列を返す */
let lastSkipToast = 0;
export async function addMediaFiles(tripId, files, extra = {}) {
  const out = [];
  const skipped = { big: 0, full: 0 };
  let free = Infinity;
  try { const est = await navigator.storage?.estimate?.(); if (est?.quota) free = est.quota - est.usage; } catch { /* 非対応 */ }
  for (const file of files) {
    const type = file.type.startsWith('video') ? 'video' : file.type.startsWith('image') ? 'image' : null;
    if (!type) continue;
    if (file.size > (type === 'video' ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES)) { skipped.big++; continue; }
    if (file.size * 1.2 > free) { skipped.full++; continue; }
    free -= file.size * 1.1;
    const meta = type === 'image' ? await imageMeta(file) : await videoMeta(file);
    const shot = type === 'image' ? await readExifDate(file) : null; // 撮影日時（EXIF）を優先
    const m = {
      id: uid(), tripId, type, blob: file, mime: file.type, name: file.name,
      takenAt: (shot || new Date(file.lastModified || Date.now())).toISOString(),
      caption: '', favorite: false, tags: [], createdAt: new Date().toISOString(),
      ...meta, ...extra,
    };
    await db.put('media', m);
    out.push(m);
  }
  // 1 件ずつ呼ばれても同じ通知を連発しない（8 秒以内は 1 回）
  const now = Date.now();
  if ((skipped.big || skipped.full) && now - lastSkipToast < 8000) return out;
  if (skipped.big || skipped.full) lastSkipToast = now;
  if (skipped.big) toast(t('{n}件は大きすぎるため追加しませんでした（動画は {max} MB まで）', { n: skipped.big, max: MAX_VIDEO_BYTES / 1048576 }), 5000);
  if (skipped.full) toast(t('保存容量が足りないため {n}件を追加できませんでした。バックアップして古い動画を整理してください', { n: skipped.full }), 6000);
  return out;
}

/** メディア削除（日記の mediaIds からも外す） */
export async function deleteMedia(media) {
  await db.delete('media', media.id);
  for (const k of ['full', 'thumb']) {
    const key = `${media.id}:${k}`;
    if (urlCache.has(key)) { URL.revokeObjectURL(urlCache.get(key)); urlCache.delete(key); }
  }
  const entries = await db.byTrip('entries', media.tripId);
  for (const e of entries) {
    if (e.mediaIds?.includes(media.id)) {
      e.mediaIds = e.mediaIds.filter((x) => x !== media.id);
      await db.put('entries', e);
    }
  }
}

const THUMB = 480;

function canvasToBlob(canvas) {
  return new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.8));
}
function drawThumb(src, w, h) {
  const scale = Math.min(1, THUMB / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * scale); c.height = Math.round(h * scale);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return canvasToBlob(c);
}

async function imageMeta(file) {
  try {
    const bmp = await createImageBitmap(file);
    const thumb = await drawThumb(bmp, bmp.width, bmp.height);
    const meta = { width: bmp.width, height: bmp.height, thumb };
    bmp.close?.();
    return meta;
  } catch { return {}; }
}

function videoMeta(file) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(file);
    v.muted = true; v.preload = 'metadata'; v.src = url;
    let finished = false;
    const done = (meta) => { if (finished) return; finished = true; URL.revokeObjectURL(url); resolve(meta); };
    let probing = false;
    v.onloadedmetadata = () => {
      if (!Number.isFinite(v.duration) || v.duration < 0.01) {
        // MediaRecorder 製の WebM は尺が Infinity になる → 末尾へシークして実尺を得る
        probing = true; v.currentTime = 1e7; return;
      }
      v.currentTime = Math.min(1, v.duration / 2);
    };
    v.onseeked = async () => {
      if (probing) { probing = false; v.currentTime = Math.min(1, (Number.isFinite(v.duration) ? v.duration : 0) / 2); return; }
      const thumb = await drawThumb(v, v.videoWidth, v.videoHeight);
      done({ duration: v.duration, width: v.videoWidth, height: v.videoHeight, thumb });
    };
    v.onerror = () => done({});
    setTimeout(() => done({ duration: v.duration || 0 }), 8000);
  });
}
