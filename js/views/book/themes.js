// 旅アルバムのテーマ定義。
// ここの色は「印刷物としてのアルバム」の固定色（UI のライト/ダークとは無関係）なので、
// CSS 変数ではなく 16 進数を直書きしている。
import { t } from '../../i18n.js';

/** テーマ一覧（選択 UI 用） */
export const THEMES = [
  { id: 'classic', name: t('クラシック'), desc: t('白い紙に大きな写真と、細い枠で囲んだ英字の地名。写真が主役の定番フォトブック') },
  { id: 'film', name: t('フィルム'), desc: t('白フチの写真と日付スタンプ。紙の手ざわりが残る、気取らないエモさ') },
  { id: 'magazine', name: t('マガジン'), desc: t('大きな写真と明朝体、縦書きの地名。余白を生かした上質な誌面') },
  { id: 'pop', name: t('ポップ@@テーマ'), desc: t('丸い写真フチと大きな色の円。明るくかわいい、いつもの TravelMemory') },
];

/** 同梱フォント（fonts/ 以下、SIL OFL） */
export const FONT_FACES = {
  zenOld: { family: 'Zen Old Mincho', weight: 600, file: 'ZenOldMincho-600.woff2' },
  shippori: { family: 'Shippori Mincho', weight: 500, file: 'ShipporiMincho-500.woff2' },
  zenKaku: { family: 'Zen Kaku Gothic New', weight: 500, file: 'ZenKakuGothicNew-500.woff2' },
  rounded500: { family: 'M PLUS Rounded 1c', weight: 500, file: 'MPLUSRounded1c-500.woff2' },
  rounded800: { family: 'M PLUS Rounded 1c', weight: 800, file: 'MPLUSRounded1c-800.woff2' },
};

// 共通の版面（1080×1350）。外側 96px・下 120px・写真の間隔 20px はテーマ内で全ページ同じ
const LAYOUT = { W: 1080, H: 1350, mx: 96, top: 96, bottom: 120, gap: 20 };

/** テーマごとの仕様。fonts の各要素は FONT_FACES のキー + 汎用フォールバック */
export const SPECS = {
  film: {
    id: 'film', ...LAYOUT,
    paper: '#F3EEE4', ink: '#2B2722', accent: '#E0662E', frame: '#FFFDF8',
    noise: 0.05, grain: 0.05,
    head: { face: 'zenOld', fallback: 'serif' },     // 見出し・キャプション・本文
    label: { face: 'zenKaku', fallback: 'sans-serif' }, // 日付などのデータラベル
    faces: ['zenOld', 'zenKaku'],
    border: 24, borderBottom: 84,
  },
  magazine: {
    id: 'magazine', ...LAYOUT,
    paper: '#FAFAF7', ink: '#111111', accent: '#2F5D50',
    noise: 0.04,
    head: { face: 'shippori', fallback: 'serif' },
    label: { face: 'zenKaku', fallback: 'sans-serif' },
    faces: ['shippori', 'zenKaku'],
  },
  pop: {
    id: 'pop', ...LAYOUT,
    paper: '#FFF6E5', ink: '#2A2440', accents: ['#F04E2A', '#2E9BFF'], sun: '#FFC93C',
    noise: 0,
    head: { face: 'rounded800', fallback: 'sans-serif' },
    label: { face: 'rounded500', fallback: 'sans-serif' },
    faces: ['rounded500', 'rounded800'],
    radius: 28, outline: 4,
  },
  // 白い紙・大きな写真・細い枠の大文字ラベル（フォトブックの定番）。
  // 細身のコンデンス体は同梱しないので、Zen Kaku Gothic New を横方向に縮めて（condense）表現する
  classic: {
    id: 'classic', ...LAYOUT,
    paper: '#FBF9F5', ink: '#1F1E1C', white: '#FFFFFF',
    noise: 0,
    head: { face: 'zenKaku', fallback: 'sans-serif' },
    label: { face: 'zenKaku', fallback: 'sans-serif' },
    faces: ['zenKaku'],
    margin: 48, gutter: 16, condense: 0.82, line: 2,
  },
};

export function getSpec(id) { return SPECS[id] || SPECS.film; }
