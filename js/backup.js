// バックアップの書き出し・読み込み（.tmbackup）
// 形式: "TMB1" + uint32LE(ヘッダ長) + ヘッダJSON(UTF-8) + Blob データを連結
//   ヘッダ: { app, format:1, exportedAt, blobs:[{size,type}], data:{ trips:[], plans:[], ... } }
//   データ中の Blob は { __blob: index } に置き換える（media.blob/thumb、vlog.bgm、show.settings.bgmBlob など）
import { db, STORES } from './db.js';
import { saveOrShare } from './native.js';
import { t as tr } from './i18n.js';

const MAGIC = 'TMB1';
// 保存対象のストアは db.js の STORES を使う（ストアを増やしてもバックアップ漏れが起きない）

// 写真なしで「旅を渡す」ときに省くストア（写真・動画と、それを素材にする作品）
const MEDIA_STORES = ['media', 'vlogs', 'shows', 'books'];

/**
 * 指定した旅（省略時はすべて）を 1 つの Blob にまとめる。
 * opts.media === false なら写真・動画・作品を省いた軽いファイル（同行者に渡す用）
 */
export async function exportTrips(tripIds, opts = {}) {
  const withMedia = opts.media !== false;
  const allTrips = await db.getAll('trips');
  const trips = tripIds ? allTrips.filter((t) => tripIds.includes(t.id)) : allTrips;
  const data = { trips };
  for (const s of STORES.slice(1)) {
    if (!withMedia && MEDIA_STORES.includes(s)) continue;
    data[s] = [];
    for (const t of trips) data[s].push(...await db.byTrip(s, t.id));
  }
  const blobs = [];
  const json = JSON.stringify(data, (k, v) => {
    if (v instanceof Blob) { blobs.push(v); return { __blob: blobs.length - 1 }; }
    return v;
  });
  const header = new TextEncoder().encode(JSON.stringify({
    app: 'TravelMemory', format: 1, exportedAt: new Date().toISOString(), kind: withMedia ? 'backup' : 'share',
    blobs: blobs.map((b) => ({ size: b.size, type: b.type })),
  }).slice(0, -1) + `,"data":${json}}`);
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, header.length, true);
  return new Blob([MAGIC, len, header, ...blobs], { type: 'application/octet-stream' });
}

/** バックアップファイルを解析して中身を返す（まだ保存しない） */
export async function readBackup(file) {
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (new TextDecoder().decode(head.slice(0, 4)) !== MAGIC) throw new Error(tr('TravelMemory のバックアップファイルではありません'));
  const hlen = new DataView(head.buffer).getUint32(4, true);
  const meta = JSON.parse(new TextDecoder().decode(await file.slice(8, 8 + hlen).arrayBuffer()));
  if (meta.app !== 'TravelMemory' || meta.format !== 1) throw new Error(tr('対応していない形式のバックアップです'));
  // Blob を元に戻す（ファイルの一部を参照するだけなので大きくてもメモリを食わない）
  let off = 8 + hlen;
  const blobs = meta.blobs.map(({ size, type }) => { const b = file.slice(off, off + size, type); off += size; return b; });
  if (off > file.size) throw new Error(tr('バックアップファイルが途中で切れています'));
  const revive = (v) => {
    if (Array.isArray(v)) return v.map(revive);
    if (v && typeof v === 'object') {
      if ('__blob' in v && Object.keys(v).length === 1) return blobs[v.__blob];
      for (const k of Object.keys(v)) v[k] = revive(v[k]);
    }
    return v;
  };
  return { exportedAt: meta.exportedAt, kind: meta.kind || 'backup', data: revive(meta.data) };
}

/** 読み込んだ内容を保存する。同じ id の旅は上書き（復元） */
export async function restoreBackup({ data }) {
  for (const t of data.trips) await db.deleteTrip(t.id).catch(() => {});
  for (const s of STORES) for (const obj of data[s] || []) await db.put(s, await materialize(obj));
  return data.trips.length;
}

/**
 * 合流: 同行者から受け取った旅を、この端末の旅に足し合わせる（消さない・上書きしない）。
 * - 旅本体: メンバー（id）と通貨（code）を足す。ほかの項目はこの端末の内容を残す
 * - 予定・支出・記録・写真など: この端末に無い id のものだけ追加
 * 戻り値: { trips: 新しく追加した旅の数, merged: 合流した旅の数, added: 追加した項目数 }
 */
export async function mergeBackup({ data }) {
  const res = { trips: 0, merged: 0, added: 0 };
  for (const inc of data.trips) {
    const cur = await db.get('trips', inc.id);
    if (!cur) { await db.put('trips', await materialize(inc)); res.trips++; continue; }
    const members = [...(cur.members || [])];
    for (const m of inc.members || []) if (!members.some((x) => x.id === m.id)) members.push(m);
    const currencies = [...(cur.currencies || [])];
    for (const c of inc.currencies || []) if (!currencies.some((x) => x.code === c.code)) currencies.push(c);
    await db.put('trips', { ...cur, members, currencies });
    res.merged++;
  }
  for (const s of STORES.slice(1)) {
    for (const obj of data[s] || []) {
      if (await db.get(s, obj.id)) continue;
      await db.put(s, await materialize(obj));
      res.added++;
    }
  }
  return res;
}

/** ファイル参照の Blob を実体化（元ファイルが消えても読めるように）。入れ子も対象 */
async function materialize(v) {
  if (v instanceof Blob) return new Blob([await v.arrayBuffer()], { type: v.type });
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) v[i] = await materialize(v[i]); return v; }
  if (v && typeof v === 'object') { for (const k of Object.keys(v)) v[k] = await materialize(v[k]); }
  return v;
}

/** Blob をファイルとして保存（ブラウザはダウンロード、アプリは共有メニュー） */
export const saveFile = (blob, name) => saveOrShare(blob, name, { title: tr('TravelMemory のバックアップ') });

export function backupName(label) {
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `travelmemory-${(label || 'all').replace(/[\\/:*?"<>|\s]+/g, '_')}-${stamp}.tmbackup`;
}
