// 広告の表示（アプリ版 = AdMob のバナー）。設定は ads-config.js。
//   - ブラウザ（Web 版）では何もしない（AdMob の SDK も読み込まない。AdSense は審査後に別途）
//   - ホームなど ADS.native.screens の画面でだけ、画面の下にバナーを出す。ほかの画面・モーダル表示中は隠す
//   - バナーの高さぶん body に --ad-space を入れ、ホームの下に余白を空ける（ボタンと重ならないように）
//   - 失敗しても例外は外に出さず、アプリ本体はそのまま動く
//   使用プラグイン: @capacitor-community/admob（window.Capacitor.Plugins.AdMob）
import { ADS } from './ads-config.js';
import { isNative, platform } from './native.js';
import { t } from './i18n.js';

const AdMob = () => window.Capacitor?.Plugins?.AdMob;

let started = null;     // 初期化の Promise（1 回だけ）
let ready = false;      // 広告を出してよい状態になったか（同意済み・初期化済み）
let shown = false;      // バナーを一度でも出したか
let visible = false;    // 今バナーが見えているか（同じ操作を繰り返さないため）
let lastOverlay = false; // 直前にモーダルが開いていたか
let wantScreen = false; // 今の画面が広告を出す画面か
let observer = null;
let lastHeight = 0;    // 最後に表示したバナーの高さ（隠したあと戻すときに使う）
let npa = false;       // パーソナライズしない広告にするか（同意の確認ができなかったとき）

const bannerId = () => {
  const c = ADS.native;
  const ids = c.bannerId[c.mode === 'production' ? 'production' : 'test'] || {};
  return ids[platform()] || '';
};
const enabled = () => isNative() && ADS.native.mode !== 'off' && !!AdMob() && !!bannerId();
const overlayOpen = () => !!document.querySelector('.overlay');

/** バナーの後ろに敷く帯（「広告」の表示と、ページの内容がバナーの周りに透けないようにする背景） */
let dock = null;
function setSpace(px) {
  const h = Math.max(0, Math.round(px || 0));
  if (h > 0) lastHeight = h;
  document.body.style.setProperty('--ad-space', h + 'px');
  document.body.classList.toggle('has-ad', h > 0);
  if (h > 0 && !dock) {
    dock = document.createElement('div');
    dock.className = 'ad-dock';
    dock.setAttribute('aria-hidden', 'true');
    dock.innerHTML = '<span class="ad-dock-label"></span>';
    dock.firstChild.textContent = t('広告');
  }
  // 必要なときだけ付け外しする（付け直すと body の変化として検知され、ループになるため）
  if (dock) { if (h > 0 && !dock.isConnected) document.body.append(dock); else if (h === 0 && dock.isConnected) dock.remove(); }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** 画面が前に出ている（アプリがアクティブ）まで待つ。WebView が visible を返さない場合に備え、最長 3 秒で先へ進む */
const whenVisible = () => document.visibilityState === 'visible' ? Promise.resolve()
  : Promise.race([wait(3000), new Promise((r) => { const f = () => { if (document.visibilityState === 'visible') { document.removeEventListener('visibilitychange', f); r(); } }; document.addEventListener('visibilitychange', f); })]);

/**
 * iOS: 追跡の許可（ATT）の確認を出す。同意（UMP）の結果に関係なく、広告の SDK を初期化する前に必ず聞く。
 * iOS はアプリがアクティブでないとき（起動直後など）の要求を黙って無視するので、前に出てから少し待って聞き、
 * まだ「未決定」のままなら（無視された）もう一度聞く。
 */
async function askTracking(ad) {
  if (platform() !== 'ios') return;
  try {
    for (let i = 0; i < 3; i++) {
      await whenVisible();
      await wait(i === 0 ? 800 : 1500);
      const att = await ad.trackingAuthorizationStatus();
      if (att?.status !== 'notDetermined') return;
      await ad.requestTrackingAuthorization();
    }
  } catch (e) { console.warn('[ads] ATT failed', e); }
}

/** 同意（UMP）→ 追跡の許可（ATT）→ SDK 初期化。広告を出せないときは false */
async function start() {
  const ad = AdMob();
  try {
    let info = null;
    try {
      info = await ad.requestConsentInfo();
      if (info.isConsentFormAvailable && info.status === 'REQUIRED') info = await ad.showConsentForm();
    } catch (e) { console.warn('[ads] consent failed', e); }
    await askTracking(ad); // 同意の確認に失敗しても、ATT は必ず聞く
    // 同意の確認そのものに失敗したとき（iPhone で起きている。AdMob 側の設定・公開前のアプリなど）は、
    // パーソナライズしない広告（npa）で出す。確認できて「広告不可」と返ったときだけ出さない
    if (info && !info.canRequestAds) return false;
    npa = !info;
    await ad.initialize({ initializeForTesting: ADS.native.mode !== 'production' });
    await ad.addListener('bannerAdSizeChanged', (size) => setSpace(visible ? size?.height : 0)); // 隠したあとに届いた通知では帯を出さない
    await ad.addListener('bannerAdFailedToLoad', () => setSpace(0));
    // モーダルが開いたら隠し、閉じたら戻す（バナーがモーダルのボタンに重ならないように）
    observer = new MutationObserver(() => {
      const o = overlayOpen();
      if (o !== lastOverlay) { lastOverlay = o; apply(); } // モーダルの開閉が変わったときだけ
    });
    observer.observe(document.body, { childList: true });
    ready = true;
    return true;
  } catch (e) {
    console.warn('[ads] start failed', e);
    return false;
  }
}

/** 今の状態（画面・モーダル）に合わせてバナーを出す/隠す */
async function apply() {
  if (!ready) return;
  const ad = AdMob();
  const show = wantScreen && !overlayOpen();
  if (show === visible) return; // 状態が変わらないなら何もしない
  visible = show;
  try {
    if (show && !shown) {
      shown = true;
      await ad.showBanner({
        adId: bannerId(), adSize: 'ADAPTIVE_BANNER', position: 'BOTTOM_CENTER', margin: 0,
        isTesting: ADS.native.mode !== 'production', npa,
      });
    } else if (show) {
      await ad.resumeBanner();
      setSpace(lastHeight);
    } else if (shown) {
      await ad.hideBanner();
      setSpace(0);
    }
  } catch (e) {
    console.warn('[ads] banner failed', e);
    if (show) { shown = false; visible = false; }
    setSpace(0);
  }
}

/** 画面が切り替わったときに app.js から呼ぶ。top は URL の先頭（'home' 'trip' など） */
export async function adsOnRoute(top) {
  if (!enabled()) return;
  wantScreen = ADS.native.screens.includes(top);
  if (!started && wantScreen) started = start(); // 広告を出す画面に来たときに初めて同意・初期化する
  if (started) { await started; apply(); }
}

/** アプリ版で広告を出す設定になっているか（設定の「広告のプライバシー設定」を出すかどうか） */
export const adsActive = () => enabled();

/**
 * 広告のプライバシー設定（同意の変更）を開く。
 * @returns {Promise<'shown'|'not-required'|'error'>} 'not-required' は同意の確認が要らない地域（日本など）
 */
export async function showAdPrivacyOptions() {
  if (!enabled()) return 'error';
  const ad = AdMob();
  try {
    const info = await ad.requestConsentInfo();
    if (info.privacyOptionsRequirementStatus !== 'REQUIRED') return 'not-required';
    await ad.showPrivacyOptionsForm();
    return 'shown';
  } catch (e) {
    console.warn('[ads] privacy options failed', e);
    return 'error';
  }
}
