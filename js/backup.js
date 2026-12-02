// バックアップの書き出し・読み込み（.tmbackup）
// 形式: "TMB1" + uint32LE(ヘッダ長) + ヘッダJSON(UTF-8) + Blob データを連結
//   ヘッダ: { app, format:1, exportedAt, blobs:[{size,type}], data:{ trips:[], plans:[], ... } }
//   データ中の Blob は { __blob: index } に置き換える（media.blob/thumb、vlog.bgm、show.settings.bgmBlob など）
import { db, STORES } from './db.js';
import { saveOrShare } from './native.js';

const MAGIC = 'TMB1';
// 保存対象のストアは db.js の STORES を使う（ストアを増やしてもバックアップ漏れが起きない）

/** 指定した旅（省略時はすべて）を 1 つの Blob にまとめる */
export async function exportTrips(tripIds) {
  const allTrips = await db.getAll('trips');
  const trips = tripIds ? allTrips.filter((t) => tripIds.includes(t.id)) : allTrips;
  const data = { trips };
  for (const s of STORES.slice(1)) {
    data[s] = [];
    for (const t of trips) data[s].push(...await db.byTrip(s, t.id));
  }
  const blobs = [];
  const json = JSON.stringify(data, (k, v) => {
    if (v instanceof Blob) { blobs.push(v); return { __blob: blobs.length - 1 }; }
    return v;
  });
  const header = new TextEncoder().encode(JSON.stringify({
    app: 'TravelMemory', format: 1, exportedAt: new Date().toISOString(),
    blobs: blobs.map((b) => ({ size: b.size, type: b.type })),
  }).slice(0, -1) + `,"data":${json}}`);
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, header.length, true);
  return new Blob([MAGIC, len, header, ...blobs], { type: 'application/octet-stream' });
}

/** バックアップファイルを解析して中身を返す（まだ保存しない） */
export async function readBackup(file) {
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (new TextDecoder().decode(head.slice(0, 4)) !== MAGIC) throw new Error('TravelMemory のバックアップファイルではありません');
  const hlen = new DataView(head.buffer).getUint32(4, true);
  const meta = JSON.parse(new TextDecoder().decode(await file.slice(8, 8 + hlen).arrayBuffer()));
  if (meta.app !== 'TravelMemory' || meta.format !== 1) throw new Error('対応していない形式のバックアップです');
  // Blob を元に戻す（ファイルの一部を参照するだけなので大きくてもメモリを食わない）
  let off = 8 + hlen;
  const blobs = meta.blobs.map(({ size, type }) => { const b = file.slice(off, off + size, type); off += size; return b; });
  if (off > file.size) throw new Error('バックアップファイルが途中で切れています');
  const revive = (v) => {
    if (Array.isArray(v)) return v.map(revive);
    if (v && typeof v === 'object') {
      if ('__blob' in v && Object.keys(v).length === 1) return blobs[v.__blob];
      for (const k of Object.keys(v)) v[k] = revive(v[k]);
    }
    return v;
  };
  return { exportedAt: meta.exportedAt, data: revive(meta.data) };
}

/** 読み込んだ内容を保存する。同じ id の旅は上書き（復元） */
export async function restoreBackup({ data }) {
  for (const t of data.trips) await db.deleteTrip(t.id).catch(() => {});
  for (const s of STORES) for (const obj of data[s] || []) await db.put(s, await materialize(obj));
  return data.trips.length;
}

/** ファイル参照の Blob を実体化（元ファイルが消えても読めるように）。入れ子も対象 */
async function materialize(v) {
  if (v instanceof Blob) return new Blob([await v.arrayBuffer()], { type: v.type });
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) v[i] = await materialize(v[i]); return v; }
  if (v && typeof v === 'object') { for (const k of Object.keys(v)) v[k] = await materialize(v[k]); }
  return v;
}

/** Blob をファイルとして保存（ブラウザはダウンロード、アプリは共有メニュー） */
export const saveFile = (blob, name) => saveOrShare(blob, name, { title: 'TravelMemory のバックアップ' });

export function backupName(label) {
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `travelmemory-${(label || 'all').replace(/[\\/:*?"<>|\s]+/g, '_')}-${stamp}.tmbackup`;
}
