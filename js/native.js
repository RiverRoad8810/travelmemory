// ネイティブアプリ（Capacitor）対応。ブラウザでは何もせず従来どおり動く。
// バンドラを使わないため、ネイティブ側が注入する window.Capacitor.Plugins を直接使う。
//   使用プラグイン: @capacitor/app, @capacitor/filesystem, @capacitor/share（広告の @capacitor-community/admob は js/ads.js で使う）

import { t } from './i18n.js';

const cap = () => window.Capacitor;
export const isNative = () => !!cap()?.isNativePlatform?.();
export const platform = () => cap()?.getPlatform?.() || 'web';
const plugin = (name) => cap()?.Plugins?.[name];

/**
 * ファイルを保存/共有する。
 * - ブラウザ: ダウンロード
 * - アプリ: 端末のキャッシュに書き出して共有メニューを開く（「ドライブに保存」「写真に保存」などを選べる）
 */
export async function saveOrShare(blob, name, { title = name } = {}) {
  if (!isNative()) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    return true;
  }
  const Filesystem = plugin('Filesystem'), Share = plugin('Share');
  if (!Filesystem || !Share) throw new Error(t('共有機能が使えません'));
  const path = `share/${Date.now()}-${name.replace(/[\\/:*?"<>|]+/g, '_')}`;
  await writeBlob(Filesystem, path, blob);
  const { uri } = await Filesystem.getUri({ directory: 'CACHE', path });
  try {
    await Share.share({ title, files: [uri], dialogTitle: title });
  } catch (e) {
    if (!/cancel/i.test(e?.message || '')) throw e; // 共有シートを閉じただけなら成功扱い
  }
  return true;
}

/**
 * 画像などを「送る」。共有シート（LINE・メール・AirDrop など）を優先し、使えなければ保存にフォールバック。
 * - アプリ: saveOrShare と同じ（共有メニュー）
 * - ブラウザ: Web Share API（iPhone Safari / Android Chrome）→ 非対応ならダウンロード
 * 戻り値: 'shared' | 'saved' | 'cancelled'
 */
export async function shareFile(blob, name, { title = name, text } = {}) {
  if (isNative()) { await saveOrShare(blob, name, { title }); return 'shared'; }
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title, text }); return 'shared'; }
    catch (e) { if (e?.name === 'AbortError') return 'cancelled'; /* それ以外は保存へ */ }
  }
  await saveOrShare(blob, name, { title });
  return 'saved';
}

/** テキストをクリップボードへ（失敗時は false） */
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* 非対応・権限なし */ }
  try {
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.append(ta); ta.select();
    const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch { return false; }
}

// 大きなファイル（動画・バックアップ）でもメモリを使いすぎないよう、3MB ずつ base64 で追記する
const CHUNK = 3 * 1024 * 1024; // 3 の倍数にして base64 の区切りをそろえる
async function writeBlob(Filesystem, path, blob) {
  for (let off = 0; off < blob.size || off === 0; off += CHUNK) {
    const data = await toBase64(blob.slice(off, off + CHUNK));
    const opts = { directory: 'CACHE', path, data, recursive: true };
    if (off === 0) await Filesystem.writeFile(opts); else await Filesystem.appendFile(opts);
    if (blob.size === 0) break;
  }
}
function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

// 戻るボタンで閉じる全画面表示（Escape で閉じられるもの）。新しい全画面 UI を作ったらここに追加する
const OVERLAYS = '.overlay, .album-viewer, .jn-lightbox, .ss-player';

/** Android の戻るボタン: モーダル/全画面表示を閉じる → 前の画面へ → ホームならアプリを閉じる */
export function initNative() {
  if (!isNative()) return;
  document.documentElement.classList.add('native', `native-${platform()}`);
  const App = plugin('App');
  App?.addListener?.('backButton', () => {
    // 開いている最前面のオーバーレイ（モーダル・ビューア・プレイヤー）に Escape を送って閉じさせる
    // 注意: position:fixed の要素は offsetParent が常に null なので、表示判定は getClientRects で行う
    const top = [...document.querySelectorAll(OVERLAYS)]
      .filter((el) => el.isConnected && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden').at(-1);
    if (top) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return; }
    const hash = location.hash.replace(/^#\/?/, '');
    if (hash) history.back(); else App.exitApp?.();
  });
}
