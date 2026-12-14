// 設定: 言語・テーマ・バックアップ・保存場所・このアプリについて
//   #/settings
import { db, mediaURL } from '../db.js';
import { t, lang, LANGS } from '../i18n.js';
import { h, icon, toast } from '../ui.js';
import { APP_VERSION } from '../pwa.js';
import { STAY_KEY, staySuggestOn } from './stay.js';
import { adsActive, showAdPrivacyOptions } from '../ads.js';
import { platform } from '../native.js';

const THEME_KEY = 'tm-theme';
/** 保存したテーマ（'' = 端末に合わせる / 'light' / 'dark'）を画面に当てる。起動時にも呼ぶ */
export function applyTheme(v) {
  if (v === undefined) { try { v = localStorage.getItem(THEME_KEY) || ''; } catch { v = ''; } }
  if (v) document.documentElement.dataset.theme = v; else delete document.documentElement.dataset.theme;
}
const savedTheme = () => { try { return localStorage.getItem(THEME_KEY) || ''; } catch { return ''; } };

/**
 * @param {HTMLElement} app
 * @param {{ bar: Function, backupTrips: Function, restoreFromFile: Function, chooseLang: Function }} ctx
 */
export async function renderSettings(app, { bar, backupTrips, restoreFromFile, chooseLang }) {
  const [trips, media] = await Promise.all([db.getAll('trips'), db.getAll('media')]);
  const cover = media.find((m) => m.type === 'image' && trips.some((tr) => tr.coverMediaId === m.id)) || media.find((m) => m.type === 'image');
  const root = h('main.page.st-page');
  app.append(bar(), root);

  const row = (ic, label, value, onClick, extra) => {
    const inner = [h('span.st-ic', icon(ic, 20)), h('span.st-label', label), value != null ? h('span.st-value', value) : null, extra || null, onClick ? icon('forward', 16) : null];
    return onClick ? h('button.st-row', { type: 'button', onclick: onClick }, inner) : h('div.st-row', inner);
  };

  // テーマ: 端末に合わせる / ライト / ダーク
  const cur = savedTheme();
  const themeSeg = h('div.st-seg', { role: 'radiogroup', 'aria-label': t('テーマ') }, [['', t('自動')], ['light', t('ライト')], ['dark', t('ダーク')]].map(([v, label]) =>
    h('label.st-seg-opt', h('input', { type: 'radio', name: 'st-theme', value: v, checked: cur === v, onchange: () => {
      try { if (v) localStorage.setItem(THEME_KEY, v); else localStorage.removeItem(THEME_KEY); } catch { /* noop */ }
      applyTheme(v);
    } }), h('span', label))));

  // 宿・体験の提案（計画の画面の「宿泊先を探す」「体験・チケットを探す」カード。楽天トラベルと KKday は広告リンク）
  const stayOn = staySuggestOn();
  const staySeg = h('div.st-seg', { role: 'radiogroup', 'aria-label': t('宿・体験の提案') }, [['on', t('表示')], ['off', t('表示しない')]].map(([v, label]) =>
    h('label.st-seg-opt', h('input', { type: 'radio', name: 'st-stay', value: v, checked: (v === 'on') === stayOn, onchange: () => {
      try { if (v === 'off') localStorage.setItem(STAY_KEY, 'off'); else localStorage.removeItem(STAY_KEY); } catch { /* noop */ }
    } }), h('span', label))));

  root.append(
    h('div.st-head', h('h1', t('設定')), h('span.eyebrow', 'Settings')), // i18n-ok（英字の飾り見出し）
    h('a.st-profile', { href: '#/trips' },
      cover ? h('span.st-photo', { style: { backgroundImage: `url(${mediaURL(cover, 'thumb')})` } }) : h('span.st-photo.empty', icon('plane', 26)),
      h('span.st-profile-text', h('strong', t('旅の記録')), h('span', t('{trips} 件・写真 {media} 枚', { trips: trips.length, media: media.length }))),
      icon('forward', 16)),
    h('section.st-list',
      row('globe', t('言語') + (lang === 'en' ? '' : ' / Language'), LANGS.find((x) => x.code === lang).name, chooseLang),
      h('div.st-row.st-theme', h('span.st-ic', icon('moon', 20)), h('span.st-label', t('テーマ')), themeSeg),
      h('div.st-row.st-theme', h('span.st-ic', icon('bed', 20)), h('span.st-label', t('宿・体験の提案')), staySeg),
    ),
    h('section.st-list',
      h('p.st-cap', t('データ')),
      row('download', t('すべてバックアップ'), t('書き出す'), () => backupTrips()),
      row('upload', t('ファイルから読み込む'), t('読み込む'), restoreFromFile),
      row('folder', t('データの保存場所'), t('この端末のみ')),
    ),
    h('section.st-list',
      p('info', t('このアプリについて'), APP_VERSION),
      p('shield', t('利用規約・プライバシー'), null),
      // アプリ版で広告を出しているときだけ（EEA などでは同意の変更画面、ほかの地域では端末の設定を案内）
      adsActive() ? row('shield', t('広告のプライバシー設定'), null, async () => {
        const r = await showAdPrivacyOptions();
        if (r !== 'shown' && platform() === 'ios') toast(t('広告のトラッキングは、iPhone の「設定」→「プライバシーとセキュリティ」→「トラッキング」でいつでも変更できます。'), 5000);
        else if (r === 'not-required') toast(t('広告 ID は端末の設定（「設定」→「Google」→「広告」）で削除・リセットできます。'), 5000);
        else if (r === 'error') toast(t('広告の設定を開けませんでした。通信状態を確認してください'), 4000);
      }) : null,
    ),
    h('p.st-foot.muted', 'TravelMemory · ', t('旅を、計画する。楽しむ。残す。')),
  );
  function p(ic, label, value) { return row(ic, label, value, () => { location.hash = '#/about'; }); }
}
