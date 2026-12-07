// PWA: Service Worker 登録・インストール案内・保存領域の永続化
export const APP_VERSION = 'v1.0.2'; // package.json の version と合わせる（tools/check_shell.py が確認）

let installEvent = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; });
window.addEventListener('appinstalled', () => { installEvent = null; });

export const canInstall = () => !!installEvent;
export async function promptInstall() {
  if (!installEvent) return false;
  installEvent.prompt();
  const { outcome } = await installEvent.userChoice;
  installEvent = null;
  return outcome === 'accepted';
}
/** claude.ai の Artifact など、manifest の無い簡易公開ページか（ダウンロードが使えない） */
export const isPreviewBuild = () => !document.querySelector('link[rel="manifest"]');
export const isStandalone = () =>
  matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

/** Service Worker を登録（https か localhost のときだけ。埋め込み表示などでは何もしない） */
export function registerSW() {
  try {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
    if (!document.querySelector('link[rel="manifest"]')) return; // 公開用の簡易ページ（manifest なし）では登録しない
    navigator.serviceWorker.register('sw.js').catch(() => {});
    // ホーム画面から使っている場合は、データを消えにくくするよう自動で依頼
    if (isStandalone()) navigator.storage?.persist?.().catch(() => {});
  } catch { /* 非対応環境 */ }
}
