// 多言語対応（共通）
//   使い方: import { t } from '../i18n.js';  t('写真を追加')  /  t('{n}枚の写真', { n: 3 })
//   キーは日本語の原文そのもの。日本語表示ではキーをそのまま使い、他の言語は辞書から引く。
//   辞書: js/locales/<言語>/<担当>.js（export default { '日本語': '訳', ... }）。
//     訳には関数も書ける（英語の単数・複数など）: '{n}枚': (v) => v.n === 1 ? '1 photo' : `${v.n} photos`
//   同じ日本語でも場面で訳し分けたいときは t('前へ@@並び') のように「@@場面」を付ける（日本語では @@ より前だけ表示）
//   言語の切り替えは setLang(code) → 再読み込み。
//   ※ 保存データ（カテゴリ名 '観光' など）は日本語キーのまま保存し、表示時だけ t() で訳す。

export const LANGS = [
  { code: 'ja', name: '日本語', locale: 'ja-JP' },
  { code: 'en', name: 'English', locale: 'en-US' },
  { code: 'zh-Hant', name: '繁體中文', locale: 'zh-TW' },
  { code: 'zh-Hans', name: '简体中文', locale: 'zh-CN' },
  { code: 'ko', name: '한국어', locale: 'ko-KR' },
];
/** 辞書ファイルの担当区分（js/locales/<言語>/<AREA>.js） */
const AREAS = ['common', 'plan', 'journal', 'works', 'movie'];
const KEY = 'tm-lang';

/** 端末の言語設定から対応言語を選ぶ */
export function detectLang(list = navigator.languages || [navigator.language || 'ja']) {
  for (const raw of list) {
    const l = String(raw || '').toLowerCase();
    if (l.startsWith('ja')) return 'ja';
    if (l.startsWith('ko')) return 'ko';
    if (l.startsWith('zh')) return /hant|tw|hk|mo/.test(l) ? 'zh-Hant' : 'zh-Hans';
    if (l.startsWith('en')) return 'en';
  }
  return 'en'; // 対応していない言語の端末は英語で表示
}

function storedLang() {
  try { return localStorage.getItem(KEY); } catch { return null; }
}
/** 手動で選んだ言語（未設定なら null = 端末に合わせる） */
export const chosenLang = () => { const s = storedLang(); return LANGS.some((x) => x.code === s) ? s : null; };
export const lang = chosenLang() || detectLang();
/** Intl 用のロケール（日付・数値の書式） */
export const locale = LANGS.find((x) => x.code === lang).locale;

/** 言語を切り替える（null で端末に合わせる）。画面を作り直すため再読み込みする */
export function setLang(code) {
  try { if (code) localStorage.setItem(KEY, code); else localStorage.removeItem(KEY); } catch { /* 保存できなくても続行 */ }
  location.reload();
}

const dict = {};
if (lang !== 'ja') {
  const mods = await Promise.all(AREAS.map((a) =>
    import(`./locales/${lang}/${a}.js`).catch((e) => { console.warn(`辞書を読み込めませんでした: ${lang}/${a}`, e); return { default: {} }; })));
  for (const m of mods) Object.assign(dict, m.default);
}
document.documentElement.lang = lang;

/** 訳されていないキー（開発時の確認用: window.__tmMissing） */
const missing = new Set();
if (lang !== 'ja') window.__tmMissing = missing;

/** 日本語の原文 → 表示言語の文言。{name} は vars で置き換える */
export function t(ja, vars) {
  if (ja == null) return '';
  // 'キー@@場面' は、同じ日本語でも場面で訳を変えたいとき用（日本語表示では @@ より前だけ出す）
  let s = ja.includes('@@') ? ja.slice(0, ja.indexOf('@@')) : ja;
  if (lang !== 'ja') {
    const v = dict[ja];
    if (v == null) missing.add(ja);
    else s = typeof v === 'function' ? v(vars || {}) : v;
  }
  return vars ? String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m)) : s;
}

/** 数値（桁区切り） */
export const fmtNum = (n, opts) => Number(n || 0).toLocaleString(locale, opts);

/**
 * canvas などで日本語用フォントの後ろに付ける、表示言語向けの代替フォント列（先頭に ", " 付き）。
 * 同梱フォントは日本語の字形・文字だけなので、ハングルや簡体字は端末のフォントで描く。
 *   ctx.font = `600 40px "Zen Old Mincho"${cjkFallback('serif')}, serif`
 */
export function cjkFallback(kind = 'sans') {
  const F = {
    sans: { 'zh-Hant': '"PingFang TC", "Microsoft JhengHei", "Noto Sans TC"', 'zh-Hans': '"PingFang SC", "Microsoft YaHei", "Noto Sans SC"', ko: '"Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR"' },
    serif: { 'zh-Hant': '"Songti TC", "PMingLiU", "Noto Serif TC"', 'zh-Hans': '"Songti SC", "SimSun", "Noto Serif SC"', ko: '"AppleMyungjo", "Batang", "Noto Serif KR"' },
  };
  const s = F[kind]?.[lang];
  return s ? ', ' + s : '';
}
