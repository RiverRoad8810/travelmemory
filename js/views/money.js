// お金ビュー: 予算と実績 / すばやく支出を記録 / 日ごとの支出一覧 / メンバー・外貨 / 割り勘精算
import { db, onChange } from '../db.js';
import { h, icon, modal, field, confirmDialog, toast, pickFiles, fmtDate, tripDays, ymd, yen } from '../ui.js';
import { shareFile, copyText, saveOrShare } from '../native.js';
import { t, lang, locale, cjkFallback } from '../i18n.js';

/** カテゴリ（計画タブと共通。色分けはせずアイコンで区別）。key は保存値（日本語のまま）で、表示は t(c.key)
 *  動的キー: '観光' '食事' '移動' '宿泊' '買い物' 'その他'（辞書 locales/<言語>/plan.js に登録済み） */
const CATS = [
  { key: '観光', slug: 'sight', icon: 'camera' }, // i18n-ok
  { key: '食事', slug: 'food', icon: 'food' }, // i18n-ok
  { key: '移動', slug: 'move', icon: 'train' }, // i18n-ok
  { key: '宿泊', slug: 'stay', icon: 'bed' }, // i18n-ok
  { key: '買い物', slug: 'shop', icon: 'bag' }, // i18n-ok
  { key: 'その他', slug: 'other', icon: 'tag' }, // i18n-ok
];
const catOf = (name) => CATS.find((c) => c.key === name) || CATS[CATS.length - 1];
/** カテゴリのアイコン（細い円の中にゴールドの線画） */
const catTile = (c, small = false) => h(`span.mn-tile.mn-cat-${c.slug}${small ? '.sm' : ''}`, { 'aria-hidden': 'true' }, icon(c.icon, small ? 15 : 18));

/** メンバーの色（キー → CSS 変数 --mn-c-<key>） */
const COLORS = ['coral', 'sky', 'sun', 'mint', 'grape', 'pink', 'orange', 'leaf'];
const colorVar = (c) => `var(--mn-c-${COLORS.includes(c) ? c : 'coral'})`;

/** よく使う通貨 */
const PRESETS = [
  ['USD', t('米ドル')], ['EUR', t('ユーロ')], ['KRW', t('韓国ウォン')], ['TWD', t('台湾ドル')], ['THB', t('タイバーツ')],
  ['CNY', t('人民元')], ['HKD', t('香港ドル')], ['SGD', t('シンガポールドル')], ['GBP', t('英ポンド')], ['AUD', t('豪ドル')],
];
const currencyName = (code) => PRESETS.find(([c]) => c === code)?.[1] || '';

/** メンバー未設定の旅は「わたし」1 人（id 固定なので後からメンバーを足しても支出はそのまま） */
const DEFAULT_MEMBERS = [{ id: 'me', name: t('わたし'), color: 'coral' }];

// ================= 計算（純粋関数。node でも動く） =================

/** 金額を円に換算（整数に丸める）。currencies: [{code, rate}]（1 単位 = rate 円）。レート不明は 0 */
export function toJPY(amount, currency, currencies = []) {
  const a = Number(amount);
  if (!Number.isFinite(a)) return 0;
  if (!currency || currency === 'JPY') return Math.round(a);
  const rate = Number(currencies.find((c) => c.code === currency)?.rate);
  return Number.isFinite(rate) && rate > 0 ? Math.round(a * rate) : 0;
}

/** 支出の円換算合計 */
export function totalJPY(expenses = [], currencies = []) {
  return expenses.reduce((s, e) => s + toJPY(e.amount, e.currency, currencies), 0);
}

/**
 * 割り勘精算。
 * - 各支出は円に換算（整数）してから splitWith のメンバーで等分。端数の 1 円は「支払った人 → メンバー順」に
 *   1 円ずつ多く負担させる（決定的・合計は必ず一致）。splitWith が空なら全員で割る。
 * - 送金リストは「いちばん多く受け取る人」と「いちばん多く払う人」を順に組み合わせる貪欲法。
 * @returns {{ total:number, balances:{id,paid,owed,net}[], transfers:{from,to,amount}[] }}
 */
export function settle(members, expenses, currencies = []) {
  const ids = members.map((m) => m.id);
  const order = new Map(ids.map((id, i) => [id, i]));
  const bal = new Map(ids.map((id) => [id, { id, paid: 0, owed: 0, net: 0 }]));
  let total = 0;
  if (!ids.length) return { total, balances: [], transfers: [] };

  for (const e of expenses) {
    const jpy = toJPY(e.amount, e.currency, currencies);
    if (!jpy) continue;
    const payer = bal.has(e.payerId) ? e.payerId : ids[0];
    let group = [...new Set((e.splitWith || []).filter((id) => bal.has(id)))];
    if (!group.length) group = ids.slice();
    group.sort((a, b) => (a === payer ? -1 : b === payer ? 1 : order.get(a) - order.get(b)));
    total += jpy;
    bal.get(payer).paid += jpy;
    const base = Math.floor(jpy / group.length);
    const rest = jpy - base * group.length;
    group.forEach((id, i) => { bal.get(id).owed += base + (i < rest ? 1 : 0); });
  }

  const balances = ids.map((id) => { const b = bal.get(id); b.net = b.paid - b.owed; return b; });
  const byAmount = (a, b) => b.amt - a.amt || order.get(a.id) - order.get(b.id);
  const cred = balances.filter((b) => b.net > 0).map((b) => ({ id: b.id, amt: b.net }));
  const debt = balances.filter((b) => b.net < 0).map((b) => ({ id: b.id, amt: -b.net }));
  const transfers = [];
  while (cred.length && debt.length) {
    cred.sort(byAmount); debt.sort(byAmount);
    const c = cred[0], d = debt[0];
    const x = Math.min(c.amt, d.amt);
    transfers.push({ from: d.id, to: c.id, amount: x });
    c.amt -= x; d.amt -= x;
    if (!c.amt) cred.shift();
    if (!d.amt) debt.shift();
  }
  return { total, balances, transfers };
}

/** 入力文字列 → 数値（全角数字・カンマ可）。不正なら NaN */
export function parseAmount(s) {
  const t = String(s ?? '').replace(/[０-９．]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[,，\s円¥￥]/g, ''); // i18n-ok
  if (!/^\d*\.?\d+$|^\d+\.$/.test(t)) return NaN;
  return Number(t);
}

const fmtNum = (n) => Number(n).toLocaleString(locale, { maximumFractionDigits: 2 });
const fmtForeign = (amount, code) => `${fmtNum(amount)} ${code}`;

// ================= 共有用の画像カード（canvas）。計画タブの「しおり」でも使う =================
// 画像はテーマ付き UI ではなく「送る絵」なので、ダークモードでも常に同じ見た目（アイボリー地 × ゴールド・明朝の見出し・細い線）で描く。
// 色は css/style.css の :root（ライト）と css/money.css のライト値を写した定数にしている。
export const CARD_W = 1080;
export const PAL = {
  bg: '#f5f0e6', surface: '#fffdf8', surface2: '#efe8da', text: '#1d1b18', muted: '#776f62', border: '#e3d9c7',
  line: '#d2c3a6', accent: '#9c7a3c', accent2: '#f1e7d2', gold: '#c9a45f', sky: '#5f7f97', skyText: '#3e5d74', plus: '#5b7a5e',
};
/** メンバー色（css/money.css の --mn-c-* ライト値） */
const CARD_MEMBER = { coral: '#b9735b', sky: '#6d8ba3', sun: '#c9a45f', mint: '#84a08a', grape: '#8c7a9a', pink: '#b88990', orange: '#b98a52', leaf: '#7f8a5c' };
/** アイコンのパス（js/ui.js の ICONS と同じ。ICONS は export されていないため写している） */
export const CARD_ICONS = {
  camera: 'M3 8a2 2 0 0 1 2-2h2l2-3h6l2 3h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8',
  food: 'M4 2v6a3 3 0 0 0 6 0V2M7 2v20M17 22V2c-2.5 1.5-3.5 4.5-3.5 8v4H17',
  train: 'M6 3h12a2 2 0 0 1 2 2v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V5a2 2 0 0 1 2-2zM4 11h16M8 15h.01M16 15h.01M7 21l2-3M17 21l-2-3',
  bed: 'M2 20V5M2 16h20v4M22 16v-4a3 3 0 0 0-3-3h-8v7M6.5 12.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3',
  bag: 'M5 7h14l-1 14H6zM9 10V6a3 3 0 0 1 6 0v4',
  tag: 'M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8zM7.5 7.5h.01',
  map: 'M12 22s-7-6.5-7-12a7 7 0 0 1 14 0c0 5.5-7 12-7 12zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5',
  plan: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z',
  plane: 'M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z',
  wallet: 'M19 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-3M3 7h16a2 2 0 0 1 2 2v3h-5a2 2 0 0 0 0 4h5M16 14h.01',
  check: 'M20 6 9 17l-5-5',
};
// 本文は Zen Kaku Gothic New（500 / 700）、見出し・金額は Shippori Mincho（500）。どちらも css/style.css の @font-face（同梱 fonts/）。
// 中国語・韓国語では同梱の日本語フォント（日本の字形・ハングルなし）は英数字だけに使い（"TM Latin" / "TM Serif Latin"）、
// 漢字・ハングルは端末の中国語/韓国語フォントで描く（style.css の :lang(zh/ko) と同じ考え方）
const ZH_KO = /^(zh|ko)/.test(lang);
const CARD_SANS = ZH_KO
  ? `"TM Latin"${cjkFallback('sans')}, sans-serif`
  : `"Zen Kaku Gothic New", "Hiragino Sans", "Noto Sans JP", "Yu Gothic UI"${cjkFallback('sans')}, sans-serif`;
const CARD_SERIF = ZH_KO
  ? `"TM Serif Latin"${cjkFallback('serif')}, serif`
  : `"Shippori Mincho", "Hiragino Mincho ProN", "Yu Mincho", "Noto Serif JP"${cjkFallback('serif')}, serif`;
/** ゴシック（weight は 500 か 700。600 以上は 700 に寄せる） */
export const cardFont = (weight, px) => `${weight >= 600 ? 700 : 500} ${px}px ${CARD_SANS}`;
/** 明朝（見出し・金額） */
export const serifFont = (px) => `500 ${px}px ${CARD_SERIF}`;
/** weight に 'serif' を渡すと明朝 */
const fontOf = (weight, px) => (weight === 'serif' ? serifFont(px) : cardFont(weight, px));
/** 単語の区切りで折り返す言語（英語・韓国語）。日本語・中国語は 1 文字ずつ */
const WORD_WRAP = lang === 'en' || lang === 'ko';

/** 同梱フォントを読み込んでから描く（失敗しても代替フォントで描ける） */
export async function cardFontsReady() {
  const sans = ZH_KO ? '"TM Latin"' : '"Zen Kaku Gothic New"';
  const serif = ZH_KO ? '"TM Serif Latin"' : '"Shippori Mincho"';
  try {
    await Promise.all([
      document.fonts.load(`500 40px ${sans}`, 'Aa1¥'),
      document.fonts.load(`700 40px ${sans}`, 'Aa1¥'),
      document.fonts.load(`500 40px ${serif}`, 'Aa1¥'),
    ]);
  } catch { /* オフライン等。代替フォントで続行 */ }
}

/** 計測・描画用の 2D コンテキスト */
export function cardCanvas(w, hgt) {
  const c = document.createElement('canvas');
  c.width = w; c.height = Math.max(1, Math.ceil(hgt));
  const g = c.getContext('2d');
  g.textBaseline = 'alphabetic';
  return { c, g };
}

export function rrectPath(g, x, y, w, hgt, r) {
  g.beginPath();
  if (g.roundRect) { g.roundRect(x, y, w, hgt, r); return; }
  r = Math.min(r, w / 2, hgt / 2);
  g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + hgt, r); g.arcTo(x + w, y + hgt, x, y + hgt, r);
  g.arcTo(x, y + hgt, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

/** 細い縁の箱（アプリの .card と同じ: 1px 相当の線・控えめな角丸・影なし） */
export function panel(g, x, y, w, hgt, { r = 20, fill = PAL.surface, line = PAL.border, lw = 2 } = {}) {
  rrectPath(g, x, y, w, hgt, r);
  if (fill) { g.fillStyle = fill; g.fill(); }
  if (lw) { g.lineWidth = lw; g.strokeStyle = line; g.stroke(); }
}

/** 横の細線 */
export function hline(g, x1, x2, y, color = PAL.border, lw = 2) {
  g.save();
  g.strokeStyle = color; g.lineWidth = lw;
  g.beginPath(); g.moveTo(x1, y); g.lineTo(x2, y); g.stroke();
  g.restore();
}

/** 細い枠で囲んだ字間の広いラベル（アプリの .frame-label）。英字は大文字に。戻り値は幅 */
export function frameLabel(g, text, x, y, { size = 24, color = PAL.accent, padX = 22, hgt = 50, lw = 2 } = {}) {
  text = String(text ?? '').toUpperCase();
  g.save();
  g.font = cardFont(500, size);
  const ls = Math.round(size * 0.14);
  if ('letterSpacing' in g) g.letterSpacing = `${ls}px`;
  const w = g.measureText(text).width + padX * 2;
  g.strokeStyle = color; g.lineWidth = lw;
  g.strokeRect(x + lw / 2, y + lw / 2, w - lw, hgt - lw);
  g.fillStyle = color; g.textBaseline = 'middle';
  // letterSpacing は最後の文字の後ろにも付くので、その分だけ右へずらして中央に見せる
  g.fillText(text, x + padX + ('letterSpacing' in g ? ls / 2 : 0), y + hgt / 2 + 1);
  g.restore();
  return w;
}

/** 24×24 グリッドの SVG パスを (x, y) に size px で描く */
export function cardIcon(g, name, x, y, size, color, lw = 2) {
  const d = CARD_ICONS[name];
  if (!d) return;
  g.save();
  g.translate(x, y); g.scale(size / 24, size / 24);
  g.lineWidth = lw; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = color;
  g.stroke(new Path2D(d));
  g.restore();
}

/** 1 行に収まらなければ末尾を「…」にする（g.font は設定済みであること） */
export function fitText(g, text, maxW) {
  text = String(text ?? '');
  if (g.measureText(text).width <= maxW) return text;
  const chars = [...text];
  while (chars.length && g.measureText(chars.join('') + '…').width > maxW) chars.pop();
  return chars.join('') + '…';
}

/** 指定サイズで収まらなければ minPx まで文字を小さくし、それでも長ければ「…」（g.font を設定して文字列を返す）。weight='serif' で明朝 */
export function fitFont(g, text, maxW, weight, px, minPx = Math.round(px * 0.7)) {
  let size = px;
  g.font = fontOf(weight, size);
  while (size > minPx && g.measureText(String(text ?? '')).width > maxW) { size -= 2; g.font = fontOf(weight, size); }
  return fitText(g, text, maxW);
}

/** 折り返す。日本語・中国語は文字単位、英語・韓国語は単語単位（1 語が長すぎるときだけ語の途中で折る）。maxLines を超えた分は「…」 */
export function wrapText(g, text, maxW, maxLines = 99) {
  const lines = [];
  const fits = (s) => g.measureText(s).width <= maxW;
  for (const para of String(text ?? '').split('\n')) {
    const start = lines.length;
    let cur = '';
    const tokens = WORD_WRAP ? (para.match(/\S+\s*|\s+/g) || ['']) : [...para];
    for (const tok of tokens) {
      if (!cur || fits(cur + tok.trimEnd())) { cur += tok; continue; }
      lines.push(cur.trimEnd());
      cur = tok.trimStart();
      // 1 語だけで幅を超える場合は文字単位で折る
      while (WORD_WRAP && cur && !fits(cur.trimEnd())) {
        let part = '';
        for (const ch of cur) { if (part && !fits(part + ch)) break; part += ch; }
        lines.push(part);
        cur = cur.slice(part.length);
      }
    }
    lines.push(cur.trimEnd());
    // 文字単位で折るとき、最後の行が 1 文字だけになったら前の行から 1 文字もらう（「紅葉 / 旅」→「紅 / 葉旅」）
    const n = lines.length;
    if (!WORD_WRAP && n - start >= 2 && [...lines[n - 1]].length === 1) {
      const prev = [...lines[n - 2]];
      if (prev.length > 2) { lines[n - 1] = prev.pop() + lines[n - 1]; lines[n - 2] = prev.join('').trimEnd(); }
    }
  }
  if (lines.length > maxLines) {
    const keep = lines.slice(0, maxLines);
    keep[maxLines - 1] = fitText(g, keep[maxLines - 1] + '…', maxW).replace(/……$/, '…');
    return keep;
  }
  return lines;
}

/** 背景（アイボリー地 + 内側に細い金の枠。本のページのように） */
export function cardBackdrop(g, w, hgt) {
  g.fillStyle = PAL.bg; g.fillRect(0, 0, w, hgt);
  g.strokeStyle = PAL.line; g.lineWidth = 2;
  g.strokeRect(29, 29, w - 58, hgt - 58);
}

/** 右上の飾り（細い金の円に飛行機の線画）。タイトルはこの左に置く */
export function cardDecor(g, w) {
  const cx = w - 150, cy = 150, r = 62;
  g.save();
  g.strokeStyle = PAL.gold; g.lineWidth = 2;
  g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke();
  g.lineWidth = 1.5;
  g.beginPath(); g.arc(cx, cy, r - 9, 0, Math.PI * 2); g.stroke();
  g.restore();
  cardIcon(g, 'plane', cx - 28, cy - 28, 56, PAL.accent, 1.4);
}

export const CARD_FOOTER_H = 120;
/** フッター「TravelMemory でつくりました」（y はフッター領域の上端） */
export function cardFooter(g, w, y) {
  hline(g, w / 2 - 44, w / 2 + 44, y + 24, PAL.gold, 2);
  const text = fitFont(g, t('TravelMemory でつくりました'), w - 240, 'serif', 28);
  const tw = g.measureText(text).width;
  const logo = 30, gap = 12;
  const x = (w - (logo + gap + tw)) / 2;
  const cy = y + 70;
  cardIcon(g, 'plane', x, cy - logo / 2, logo, PAL.accent, 1.8);
  g.fillStyle = PAL.muted; g.textBaseline = 'middle';
  g.fillText(text, x + logo + gap, cy + 1);
  g.textBaseline = 'alphabetic';
}

export const canvasToPNG = (c) => new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error(t('画像を作れませんでした')))), 'image/png'));
export const safeName = (s) => String(s || t('旅')).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);

/**
 * 画像のプレビュー → 「送る」（共有シート）/「保存」。複数枚なら 1 枚ずつ送る（共有シートはタップごとにしか開けないため）。
 * openModal: 各ビューの modal ラッパー（離脱時に閉じられるもの）
 */
export function previewShare(openModal, { title, blobs, fileBase, shareTitle, text, hint }) {
  const urls = blobs.map((b) => URL.createObjectURL(b));
  const names = blobs.map((_, i) => `${fileBase}${blobs.length > 1 ? `-${i + 1}` : ''}.png`);
  let next = 0;
  const multi = blobs.length > 1;
  const label = () => (multi ? t('送る（{i}/{n}枚目）', { i: next + 1, n: blobs.length }) : t('送る'));
  const m = openModal({
    title,
    content: h('div.mn-share',
      h('p.hint.mn-share-hint', icon('shield', 14), hint || t('写真は使わず文字だけの画像です。位置情報は含まれません。')),
      multi ? h('p.hint', t('長いので {n} 枚に分けました。「送る」を押すたびに 1 枚ずつ送れます。', { n: blobs.length })) : null,
      h('div.mn-share-imgs', urls.map((u, i) => h('img.mn-share-img', { src: u, alt: t('{title}（{i}枚目）', { title, i: i + 1 }), loading: 'lazy' }))),
    ),
    actions: [
      { label: t('キャンセル') },
      {
        label: multi ? t('すべて保存') : t('保存'), onClick: async () => {
          try { for (let i = 0; i < blobs.length; i++) await saveOrShare(blobs[i], names[i], { title: shareTitle }); }
          catch { toast(t('保存できませんでした')); return false; }
          toast(multi ? t('{n} 枚の画像を保存しました', { n: blobs.length }) : t('画像を保存しました'));
        },
      },
      {
        label: label(), primary: true, onClick: async () => {
          let r;
          try { r = await shareFile(blobs[next], names[next], { title: shareTitle, text }); }
          catch { toast(t('送れませんでした')); return false; }
          if (r === 'cancelled') return false;
          if (r === 'saved') toast(t('共有に対応していないため、画像を保存しました'));
          next++;
          if (next < blobs.length) {
            const b = m.el.querySelector('.modal-foot .btn.primary');
            if (b) b.textContent = label();
            return false;
          }
        },
      },
    ],
    onClose: () => urls.forEach((u) => URL.revokeObjectURL(u)),
  });
  return m;
}

/** 円表記（全角を使わず画像でも詰まらないよう ¥ + 3 桁区切り） */
const yenTxt = (n) => '¥' + Math.round(Number(n) || 0).toLocaleString(locale);

/** 右向き矢印を線で描く（文字の「→」はフォントによって形が変わるため） */
function drawArrow(g, x1, x2, y, color, lw = 6) {
  g.save();
  g.strokeStyle = color; g.lineWidth = lw; g.lineCap = 'round'; g.lineJoin = 'round';
  g.beginPath(); g.moveTo(x1, y); g.lineTo(x2, y);
  g.moveTo(x2 - 18, y - 16); g.lineTo(x2, y); g.lineTo(x2 - 18, y + 16);
  g.stroke();
  g.restore();
}

function dot(g, x, y, r, color) {
  g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fillStyle = color; g.fill();
}

/**
 * 精算結果の画像（幅 1080px の PNG Blob）
 * data: { title, total, count, dateText, balances:[{name,color,paid,owed,net}], transfers:[{from,to,fromColor,toColor,amount}], rates }
 */
export async function drawSettlementCard(data) {
  await cardFontsReady();
  const W = CARD_W, P = 76, IW = W - P * 2;
  const { g: mg } = cardCanvas(1, 1);
  mg.font = serifFont(68);
  const titleLines = wrapText(mg, data.title || t('旅'), W - P - 270, 3);

  const BAL_H = 124, TR_H = 112, CARD_PAD = 24, TOTAL_H = 236;
  const nTr = Math.max(1, data.transfers.length);
  const H = 84 + 50 + 36 + titleLines.length * 86 + 20 + 44 + 40
    + TOTAL_H + 56
    + 64 + CARD_PAD * 2 + data.balances.length * BAL_H + 52
    + 64 + CARD_PAD * 2 + nTr * (TR_H + 12) - 12 + 32
    + (data.rates ? 52 : 0) + CARD_FOOTER_H + 28;
  const { c, g } = cardCanvas(W, H);
  cardBackdrop(g, W, H);
  cardDecor(g, W);

  let y = 84;
  frameLabel(g, t('お金の精算'), P, y);
  y += 50 + 36;
  g.fillStyle = PAL.text; g.font = serifFont(68);
  for (const line of titleLines) { y += 70; g.fillText(line, P, y); y += 16; }
  y += 20;
  g.font = cardFont(500, 30); g.fillStyle = PAL.muted;
  g.fillText(fitText(g, t('{date} 時点・支出 {n}件', { date: data.dateText, n: data.count }), IW), P, y + 32);
  y += 44 + 40;

  // 合計（上は金、下は細い線。数字は大きな明朝）
  hline(g, P, P + IW, y, PAL.gold, 2);
  g.fillStyle = PAL.accent;
  g.fillText(fitFont(g, t('みんなで使ったお金の合計'), IW - 120, 700, 30), P, y + 66);
  g.fillStyle = PAL.text; g.font = serifFont(104);
  g.fillText(fitText(g, yenTxt(data.total), IW - 120), P - 4, y + 190);
  cardIcon(g, 'wallet', P + IW - 84, y + 112, 76, PAL.gold, 1.4);
  hline(g, P, P + IW, y + TOTAL_H - 4, PAL.border, 2);
  y += TOTAL_H + 56;

  // 立て替え / 負担
  g.fillStyle = PAL.text;
  g.fillText(fitFont(g, t('それぞれの立て替えと負担'), IW, 'serif', 40), P, y + 40);
  y += 64;
  const balH = CARD_PAD * 2 + data.balances.length * BAL_H;
  panel(g, P, y, IW, balH);
  data.balances.forEach((b, i) => {
    const ry = y + CARD_PAD + i * BAL_H;
    if (i) hline(g, P + 36, P + IW - 36, ry, PAL.border, 2);
    const right = P + IW - 40;
    const netLabel = b.net > 0 ? t('受け取る') : b.net < 0 ? t('払う') : t('精算なし');
    const netVal = b.net ? yenTxt(Math.abs(b.net)) : '±0';
    const netColor = b.net > 0 ? PAL.plus : b.net < 0 ? PAL.accent : PAL.muted;
    g.textAlign = 'right';
    g.font = serifFont(48); g.fillStyle = netColor;
    g.fillText(netVal, right, ry + 60);
    const netW = g.measureText(netVal).width;
    g.font = cardFont(700, 24);
    g.fillText(netLabel, right, ry + 98);
    g.textAlign = 'left';
    dot(g, P + 52, ry + 46, 12, CARD_MEMBER[b.color] || CARD_MEMBER.coral);
    g.fillStyle = PAL.text; g.font = cardFont(700, 38);
    g.fillText(fitText(g, b.name, IW - 140 - netW - 30), P + 80, ry + 58);
    g.fillStyle = PAL.muted; g.font = cardFont(500, 27);
    g.fillText(fitText(g, t('立て替え {paid}・負担 {owed}', { paid: yenTxt(b.paid), owed: yenTxt(b.owed) }), IW - 300), P + 80, ry + 98);
  });
  y += balH + 52;

  // 送金リスト
  g.fillStyle = PAL.text;
  g.fillText(fitFont(g, t('だれが・だれに・いくら払う？'), IW, 'serif', 40), P, y + 40);
  y += 64;
  const trH = CARD_PAD * 2 + nTr * (TR_H + 12) - 12;
  panel(g, P, y, IW, trH);
  const x0 = P + CARD_PAD, rw = IW - CARD_PAD * 2;
  if (!data.transfers.length) {
    const ry = y + CARD_PAD;
    panel(g, x0, ry, rw, TR_H, { r: 14, fill: PAL.accent2, line: PAL.line, lw: 1.5 });
    cardIcon(g, 'check', x0 + 30, ry + 32, 48, PAL.accent, 2.4);
    g.fillStyle = PAL.accent;
    g.fillText(fitFont(g, t('精算は不要です（全員ぴったり）'), rw - 124, 700, 34), x0 + 100, ry + 70);
  }
  data.transfers.forEach((tr, i) => {
    const ry = y + CARD_PAD + i * (TR_H + 12);
    const cy = ry + TR_H / 2;
    panel(g, x0, ry, rw, TR_H, { r: 14, fill: PAL.accent2, line: PAL.line, lw: 1.5 });
    const NAME_W = 236;
    const who = (name, color, x) => {
      dot(g, x + 22, cy, 11, CARD_MEMBER[color] || CARD_MEMBER.coral);
      g.fillStyle = PAL.text; g.font = cardFont(700, 34); g.textBaseline = 'middle';
      g.fillText(fitText(g, name, NAME_W - 48), x + 44, cy + 2);
      g.textBaseline = 'alphabetic';
    };
    who(tr.from, tr.fromColor, x0 + 12);
    drawArrow(g, x0 + 12 + NAME_W + 8, x0 + 12 + NAME_W + 92, cy, PAL.accent, 3);
    who(tr.to, tr.toColor, x0 + 12 + NAME_W + 108);
    g.textAlign = 'right'; g.textBaseline = 'middle';
    g.fillStyle = PAL.text; g.font = serifFont(46);
    g.fillText(fitText(g, yenTxt(tr.amount), rw - (12 + NAME_W * 2 + 108) - 24), x0 + rw - 28, cy + 2);
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  });
  y += trH + 32;

  if (data.rates) {
    g.fillStyle = PAL.muted; g.font = cardFont(500, 27);
    g.fillText(fitText(g, data.rates, IW), P, y + 30);
    y += 52;
  }
  cardFooter(g, W, H - CARD_FOOTER_H - 28);
  return canvasToPNG(c);
}

/** レシート写真を縮小（長辺 1600px・JPEG 0.8）。canvas で描き直すので EXIF（位置情報など）も消える */
export async function shrinkImage(file, max = 1600, quality = 0.8) {
  let src, w, hgt, url;
  try {
    src = await createImageBitmap(file, { imageOrientation: 'from-image' });
    w = src.width; hgt = src.height;
  } catch {
    url = URL.createObjectURL(file);
    src = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img); img.onerror = () => reject(new Error(t('画像を読み込めませんでした')));
      img.src = url;
    });
    w = src.naturalWidth; hgt = src.naturalHeight;
  }
  try {
    const s = Math.min(1, max / Math.max(w, hgt));
    const cw = Math.max(1, Math.round(w * s)), ch = Math.max(1, Math.round(hgt * s));
    const { c, g } = cardCanvas(cw, ch);
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, cw, ch); // 透過 PNG でも JPEG で黒くならないように
    g.drawImage(src, 0, 0, cw, ch);
    return await new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error(t('画像を変換できませんでした')))), 'image/jpeg', quality));
  } finally {
    src.close?.();
    if (url) URL.revokeObjectURL(url);
  }
}

// ================= ビュー =================

export default {
  id: 'money', title: t('お金'), icon: 'wallet',

  async render(root, ctx) {
    const { trip, tripId } = ctx;
    let [expenses, plans] = await Promise.all([db.byTrip('expenses', tripId), db.byTrip('plans', tripId)]);
    let alive = true;
    let currentModal = null;
    let reloadTimer = null;

    const days = () => tripDays(trip);
    const members = () => (Array.isArray(trip.members) && trip.members.length ? trip.members : DEFAULT_MEMBERS);
    const currencies = () => (Array.isArray(trip.currencies) ? trip.currencies : []);
    const isGroup = () => members().length >= 2;
    const memberOf = (id) => members().find((m) => m.id === id);
    const nameOf = (id) => memberOf(id)?.name || t('（不明）');
    const jpyOf = (e) => toJPY(e.amount, e.currency, currencies());

    // 前回の入力（支払った人・通貨・カテゴリ）を覚えておく
    const PREF_KEY = `tm-money-${tripId}`;
    const loadPref = () => { try { return JSON.parse(localStorage.getItem(PREF_KEY)) || {}; } catch { return {}; } };
    const savePref = (p) => { try { localStorage.setItem(PREF_KEY, JSON.stringify(p)); } catch { /* storage 不可 */ } };

    const openModal = (opts) => {
      currentModal?.close();
      const m = modal({ ...opts, onClose: () => { if (currentModal === m) currentModal = null; opts.onClose?.(); } });
      currentModal = m;
      return m;
    };

    function defaultDate() {
      const d = days();
      const today = ymd();
      if (!d.length) return today;
      return d.includes(today) ? today : d[0];
    }

    function newDraft() {
      const pref = loadPref();
      const ms = members();
      return {
        amount: '', title: '', memo: '',
        payerId: ms.some((m) => m.id === pref.payerId) ? pref.payerId : ms[0].id,
        category: CATS.some((c) => c.key === pref.category) ? pref.category : '食事', // i18n-ok
        currency: currencies().some((c) => c.code === pref.currency) ? pref.currency : 'JPY',
        date: defaultDate(),
        split: new Set(ms.map((m) => m.id)),
      };
    }

    // ---------- DOM 骨格 ----------
    const headInfo = h('span.mn-head-info.muted');
    const membersBar = h('div.mn-members-bar');
    const sumEl = h('section.card.mn-card.mn-summary');
    const addEl = h('section.card.mn-card.mn-add');
    const listEl = h('section.mn-list');
    const settleEl = h('section.card.mn-card.mn-settle');

    root.append(
      h('div.section-head.mn-head',
        h('div.mn-head-title', h('h2', t('お金')), headInfo),
        h('div.toolbar',
          h('button.btn.small.mn-tool', { onclick: editMembers }, icon('edit', 14), t('メンバー')),
          h('button.btn.small.mn-tool', { onclick: editCurrencies }, icon('wallet', 14), t('通貨')),
        ),
      ),
      membersBar,
      h('div.mn-layout',
        h('div.mn-main', addEl, listEl),
        h('aside.mn-side', sumEl, settleEl),
      ),
    );

    // ---------- メンバー表示 ----------
    function renderMembersBar() {
      const ms = members();
      membersBar.replaceChildren(
        ...ms.map((m) => h('span.mn-member', { style: { '--mc': colorVar(m.color) } }, h('i.mn-dot'), m.name)),
        isGroup() ? null : h('button.mn-hint-btn', { onclick: editMembers }, icon('plus', 14), t('一緒に行く人を追加すると割り勘できます')),
      );
    }

    // ---------- 集計 ----------
    function renderSummary() {
      const budget = Number(trip.budget) || 0;
      const planned = plans.reduce((s, p) => s + (Number(p.cost) || 0), 0);
      const actual = totalJPY(expenses, currencies());
      const hasBudget = budget > 0;
      const scale = hasBudget ? budget : Math.max(planned, actual, 1);
      const bar = (label, value, cls) => {
        const over = hasBudget && value > budget;
        const pct = Math.round((value / scale) * 100);
        return h('div.mn-bar-row' + (over ? '.over' : ''),
          h('div.mn-bar-label', h('span', label), h('span.mn-num', yen(value) + (hasBudget ? `（${pct}%）` : ''))),
          h('div.mn-bar.' + cls, { role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.min(100, pct) },
            h('div', { style: { width: Math.min(100, pct) + '%' } })),
        );
      };
      const over = hasBudget && actual > budget;
      const byCat = CATS.map((c) => ({ c, sum: expenses.filter((e) => catOf(e.category) === c).reduce((s, e) => s + jpyOf(e), 0) }))
        .filter((x) => x.sum > 0).sort((a, b) => b.sum - a.sum);

      sumEl.classList.toggle('over', over);
      sumEl.replaceChildren(
        h('div.mn-card-head', h('h3', t('予算と実績'))),
        h('div.mn-stats',
          h('div.stat.sun', t('予算'), h('b', hasBudget ? yen(budget) : '—')),
          h('div.stat.sky', t('予定'), h('b', yen(planned))),
          h('div.stat.coral' + (over ? '.mn-over' : ''), t('実績'), h('b', yen(actual))),
        ),
        bar(t('予定（計画の費用）'), planned, 'plan'),
        bar(t('実績（使ったお金）'), actual, 'actual'),
        hasBudget
          ? h('p.mn-status' + (over ? '.over' : ''), over ? [icon('warning', 15), t('予算を {amount} オーバーしています', { amount: yen(actual - budget) })] : t('予算の残り {amount}', { amount: yen(budget - actual) }))
          : h('button.mn-link', { onclick: () => ctx.navigate(`#/trip/${tripId}/plan`) }, t('計画タブで予算を設定する'), icon('forward', 14)),
        byCat.length ? h('ul.mn-breakdown', byCat.map(({ c, sum }) => h(`li.mn-cat-${c.slug}`,
          h('div.mn-bd-row', h('span.mn-bd-name', catTile(c, true), t(c.key)), h('span.mn-num', yen(sum))),
          h('div.mn-bd-bar', h('div', { style: { width: (actual ? (sum / actual) * 100 : 0) + '%' } })),
        ))) : null,
      );
    }

    // ---------- 支出フォーム（クイック追加と編集で共用） ----------
    /** draft を編集するフォーム。戻り値の el を置き、submit() で保存 */
    function expenseForm(draft, { full = false, onSubmit, receipt = null } = {}) {
      const wrap = h('div.mn-form');
      const chip = (label, on, onclick, style) => h('button.mn-chip' + (on ? '.on' : ''), { type: 'button', 'aria-pressed': on ? 'true' : 'false', onclick, style }, label);

      function convHint() {
        if (draft.currency === 'JPY') return '';
        const n = parseAmount(draft.amount);
        return Number.isFinite(n) ? `≈ ${yen(toJPY(n, draft.currency, currencies()))}`
          : t('1 {code} = {rate} 円', { code: draft.currency, rate: fmtNum(currencies().find((c) => c.code === draft.currency)?.rate || 0) });
      }
      const hintEl = h('span.mn-conv');

      function paint() {
        const ms = members();
        const curs = currencies();
        if (draft.currency !== 'JPY' && !curs.some((c) => c.code === draft.currency)) draft.currency = 'JPY';
        const amountIn = h('input.mn-amount', {
          type: 'text', inputMode: 'decimal', autocomplete: 'off', placeholder: '0', value: draft.amount, 'aria-label': t('金額'),
          oninput: (e) => { draft.amount = e.target.value; hintEl.textContent = convHint(); },
          onkeydown: enterSubmit,
        });
        const curSel = curs.length ? h('select.mn-cur', {
          'aria-label': t('通貨'), onchange: (e) => { draft.currency = e.target.value; hintEl.textContent = convHint(); },
        }, h('option', { value: 'JPY' }, t('円')), curs.map((c) => h('option', { value: c.code }, c.code))) : null;
        if (curSel) curSel.value = draft.currency;
        hintEl.textContent = convHint();

        wrap.replaceChildren(
          h('div.mn-amount-row',
            curs.length ? null : h('span.mn-yen', '¥'),
            amountIn, curSel),
          hintEl,
          h('input.mn-title', {
            type: 'text', placeholder: t('何に使った？（例: ランチ）'), maxLength: 60, value: draft.title, 'aria-label': t('内容'),
            oninput: (e) => { draft.title = e.target.value; }, onkeydown: enterSubmit,
          }),
          h('div.mn-chips', { role: 'group', 'aria-label': t('カテゴリ') },
            CATS.map((c) => {
              const b = chip([catTile(c, true), t(c.key)], draft.category === c.key, () => { draft.category = c.key; paint(); });
              b.classList.add('mn-cat-chip', `mn-cat-${c.slug}`);
              return b;
            })),
          ms.length >= 2 ? h('div.mn-field', h('span.field-label', t('払った人')),
            h('div.mn-chips', { role: 'group', 'aria-label': t('払った人') },
              ms.map((m) => chip([h('i.mn-dot'), m.name], draft.payerId === m.id, () => { draft.payerId = m.id; paint(); }, { '--mc': colorVar(m.color) })))) : null,
          ms.length >= 2 ? h('div.mn-field', h('span.field-label', t('だれの分？（{detail}）', {
            detail: draft.split.size === ms.length ? t('全員で割り勘')
              : draft.split.size === 1 ? t('{name}の分', { name: ms.find((m) => draft.split.has(m.id))?.name }) : t('{n}人で割り勘', { n: draft.split.size }),
          })),
            h('div.mn-chips', { role: 'group', 'aria-label': t('割り勘する人') },
              chip(t('全員'), draft.split.size === ms.length, () => {
                draft.split = draft.split.size === ms.length ? new Set([draft.payerId]) : new Set(ms.map((m) => m.id)); paint();
              }),
              ms.map((m) => chip([h('i.mn-dot'), m.name], draft.split.has(m.id), () => {
                if (draft.split.has(m.id)) { if (draft.split.size > 1) draft.split.delete(m.id); else toast(t('1人以上選んでください')); }
                else draft.split.add(m.id);
                paint();
              }, { '--mc': colorVar(m.color) })))) : null,
          h('div.mn-row',
            h('label.mn-field.mn-date', h('span.field-label', t('日付')),
              h('input', { type: 'date', value: draft.date, onchange: (e) => { draft.date = e.target.value; } })),
            full ? null : h('button.btn.primary.mn-save', { type: 'button', onclick: () => onSubmit?.() }, icon('plus', 16), t('支出を追加')),
          ),
          full ? field(t('メモ'), h('textarea', { rows: 2, value: draft.memo, placeholder: t('任意'), oninput: (e) => { draft.memo = e.target.value; } })) : null,
          full && receipt ? receiptField() : null,
        );
      }

      // レシート写真（編集モーダルのみ）。receipt = { url(): objectURL, view() }（editExpense が管理）
      function receiptField() {
        const pick = async () => {
          const [file] = await pickFiles({ accept: 'image/*', multiple: false });
          if (!file) return;
          try { draft.receipt = await shrinkImage(file); }
          catch { toast(t('この画像は読み込めませんでした')); return; }
          paint();
        };
        const remove = () => { draft.receipt = null; paint(); };
        return h('div.mn-field.mn-receipt', h('span.field-label', t('レシート')),
          draft.receipt
            ? h('div.mn-receipt-row',
              h('button.mn-receipt-thumb', { type: 'button', onclick: () => receipt.view(), 'aria-label': t('レシートを大きく表示') },
                h('img', { src: receipt.url(), alt: '' })),
              h('div.mn-receipt-btns',
                h('button.btn.small', { type: 'button', onclick: pick }, icon('camera', 14), t('撮り直す・選び直す')),
                h('button.btn.small.danger', { type: 'button', onclick: remove }, icon('trash', 14), t('削除'))))
            : h('button.btn.small.mn-receipt-add', { type: 'button', onclick: pick }, icon('camera', 14), t('レシートを撮る・選ぶ')),
          h('small.hint', draft.receipt ? t('タップで大きく表示。写真はこの支出だけに保存され、アルバムには入りません。') : t('写真はこの支出だけに保存され、アルバムには入りません。')),
        );
      }
      function enterSubmit(e) { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); onSubmit?.(); } }
      paint();
      return { el: wrap, paint, focus: () => wrap.querySelector('.mn-amount')?.focus() };
    }

    /** draft → 保存用オブジェクト（不正なら toast して null） */
    function draftToExpense(draft, base = {}) {
      const n = parseAmount(draft.amount);
      if (!Number.isFinite(n) || n <= 0) { toast(t('金額を入力してください')); return null; }
      const amount = draft.currency === 'JPY' ? Math.round(n) : Math.round(n * 100) / 100;
      const ms = members();
      const split = ms.filter((m) => draft.split.has(m.id)).map((m) => m.id);
      const obj = {
        ...base, tripId,
        date: draft.date || defaultDate(),
        title: draft.title.trim() || t(catOf(draft.category).key), // 内容が空ならカテゴリ名（表示言語で保存）
        amount, currency: draft.currency,
        payerId: ms.some((m) => m.id === draft.payerId) ? draft.payerId : ms[0].id,
        // 1 人旅のときは「全員」（空配列）として保存 → あとでメンバーを足すと自動で割り勘に含まれる
        splitWith: ms.length >= 2 ? split : [],
        category: draft.category,
        memo: (draft.memo || '').trim(),
        createdAt: base.createdAt || new Date().toISOString(),
      };
      // レシート（Blob）は支出レコードに直接持つ（media ストアには入れない → アルバムに混ざらない）
      if ('receipt' in draft) { if (draft.receipt) obj.receipt = draft.receipt; else delete obj.receipt; }
      return obj;
    }

    function upsert(obj) {
      const i = expenses.findIndex((x) => x.id === obj.id);
      if (i >= 0) expenses[i] = obj; else expenses.push(obj);
    }

    // ---------- クイック追加 ----------
    let quick = newDraft();
    let quickForm = null;
    let quickMembersSig = members().map((m) => m.id).join(',');
    let saving = false; // 連打・Enter 連続での二重登録を防ぐ
    async function quickSave() {
      if (saving) return;
      const obj = draftToExpense(quick);
      if (!obj) { quickForm.focus(); return; }
      saving = true;
      try { await db.put('expenses', obj); } finally { saving = false; }
      upsert(obj);
      savePref({ payerId: quick.payerId, currency: quick.currency, category: quick.category });
      toast(t('{title} {amount} を記録しました', { title: obj.title, amount: obj.currency === 'JPY' ? yen(obj.amount) : fmtForeign(obj.amount, obj.currency) }));
      quick.amount = ''; quick.title = '';
      quickForm.paint();
      renderData();
      quickForm.focus();
    }
    function renderAdd() {
      // メンバー構成が変わったら割り勘先を全員に戻す
      const ids = members().map((m) => m.id);
      const sig = ids.join(',');
      if (sig !== quickMembersSig) { quick.split = new Set(ids); quickMembersSig = sig; }
      quick.split = new Set([...quick.split].filter((id) => ids.includes(id)));
      if (!quick.split.size || !ids.includes(quick.payerId)) { quick.split = new Set(ids); if (!ids.includes(quick.payerId)) quick.payerId = ids[0]; }
      quickForm = expenseForm(quick, { onSubmit: quickSave });
      addEl.replaceChildren(h('div.mn-card-head', h('h3', t('支出を追加'))), quickForm.el);
    }

    // ---------- 編集 ----------
    function editExpense(e) {
      const draft = {
        amount: String(e.amount ?? ''), title: e.title || '', memo: e.memo || '',
        payerId: e.payerId, category: catOf(e.category).key, currency: e.currency || 'JPY', date: e.date || defaultDate(),
        split: new Set(e.splitWith?.length ? e.splitWith : members().map((m) => m.id)),
        receipt: e.receipt instanceof Blob ? e.receipt : null,
      };
      // レシートの objectURL は 1 つだけ持ち、写真を差し替えたら作り直す。モーダルを閉じたら revoke
      let rURL = null, rBlob = null, viewer = null;
      const receipt = {
        url() {
          if (rBlob !== draft.receipt) { if (rURL) URL.revokeObjectURL(rURL); rBlob = draft.receipt; rURL = rBlob ? URL.createObjectURL(rBlob) : null; }
          return rURL;
        },
        view() {
          const src = receipt.url();
          if (!src) return;
          // 編集モーダルの上に重ねる（openModal だと編集モーダルが閉じてしまうので modal を直接使う）
          viewer = modal({ title: t('レシート'), wide: true, content: h('div.mn-receipt-big', h('img', { src, alt: t('レシートの写真') })),
            onClose: () => { viewer = null; } });
        },
        cleanup() { viewer?.close(); if (rURL) URL.revokeObjectURL(rURL); rURL = null; rBlob = null; },
      };
      if (draft.currency !== 'JPY' && !currencies().some((c) => c.code === draft.currency)) {
        toast(t('通貨 {code} のレートが見つかりません。通貨に追加してください', { code: draft.currency }), 4000);
      }
      let m = null;
      const save = async () => {
        const obj = draftToExpense(draft, e);
        if (!obj) return false;
        await db.put('expenses', obj);
        upsert(obj);
        renderData();
        toast(t('保存しました'));
        return true;
      };
      const form = expenseForm(draft, { full: true, receipt, onSubmit: async () => { if (await save()) m?.close(); } });
      m = openModal({
        title: t('支出を編集'), content: form.el,
        actions: [
          { label: t('削除'), danger: true, onClick: () => removeExpense(e) },
          { label: t('キャンセル') },
          { label: t('保存'), primary: true, onClick: save },
        ],
        onClose: () => receipt.cleanup(),
      });
    }

    async function removeExpense(e) {
      if (!(await confirmDialog(t('「{title}」（{amount}）を削除しますか？', { title: e.title, amount: yen(jpyOf(e)) })))) return false;
      await db.delete('expenses', e.id);
      expenses = expenses.filter((x) => x.id !== e.id);
      renderData();
      toast(t('削除しました'));
      return true;
    }

    // ---------- 一覧 ----------
    function dayLabel(date) {
      const d = days();
      const i = d.indexOf(date);
      if (!date) return t('日付なし');
      if (i >= 0) return t('{n}日目 {date}', { n: i + 1, date: fmtDate(date) });
      if (d.length && date < d[0]) return t('出発前 {date}', { date: fmtDate(date) });
      if (d.length && date > d.at(-1)) return t('帰ったあと {date}', { date: fmtDate(date) });
      return fmtDate(date);
    }

    function renderList() {
      if (!expenses.length) {
        listEl.replaceChildren(h('div.mn-empty', icon('wallet', 36), h('strong', t('最初の支出を記録しよう')),
          h('p.muted', t('金額を入れて「支出を追加」を押すだけ。外貨やメンバーごとの立て替えもOK。')),
          h('button.btn.small', { onclick: () => { addEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); quickForm?.focus(); } }, icon('edit', 14), t('金額を入力する'))));
        return;
      }
      const groups = new Map();
      for (const e of [...expenses].sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''))) {
        const k = e.date || '';
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(e);
      }
      const today = ymd();
      listEl.replaceChildren(
        h('div.mn-card-head.mn-list-head', h('h3', t('支出の一覧')), h('span.muted', t('{n}件', { n: expenses.length }))),
        ...[...groups].map(([date, items]) => h('section.mn-day' + (date === today ? '.today' : ''),
          h('header.mn-day-head', h('strong', dayLabel(date)), date === today ? h('span.chip.accent', t('今日')) : null,
            h('span.mn-num.mn-day-total', yen(items.reduce((s, e) => s + jpyOf(e), 0)))),
          h('ul.mn-items', items.map(renderItem)),
        )),
      );
    }

    function renderItem(e) {
      const c = catOf(e.category);
      const payer = memberOf(e.payerId);
      const ms = members();
      const sw = (e.splitWith || []).filter((id) => memberOf(id));
      const partial = isGroup() && sw.length && sw.length < ms.length;
      const foreign = e.currency && e.currency !== 'JPY';
      const hasReceipt = e.receipt instanceof Blob;
      return h(`li.mn-item.mn-cat-${c.slug}`,
        h('button.mn-item-btn', {
          onclick: () => editExpense(e),
          'aria-label': hasReceipt
            ? t('{cat}「{title}」{amount}（レシートあり）を編集', { cat: t(c.key), title: e.title, amount: yen(jpyOf(e)) })
            : t('{cat}「{title}」{amount} を編集', { cat: t(c.key), title: e.title, amount: yen(jpyOf(e)) }),
        },
          catTile(c),
          h('span.mn-item-body',
            h('strong.mn-item-title', e.title,
              hasReceipt ? h('span.mn-receipt-mark', { title: t('レシートあり') }, icon('camera', 14)) : null),
            h('span.mn-item-meta',
              isGroup() ? h('span.mn-payer', { style: { '--mc': colorVar(payer?.color) } }, h('i.mn-dot'), t('{name}が支払い', { name: payer?.name || t('（不明）') })) : null,
              partial ? h('span', sw.length === 1 ? t('{name}の分', { name: nameOf(sw[0]) }) : t('{n}人で割り勘', { n: sw.length })) : null,
              e.memo ? h('span.mn-item-memo', e.memo) : null,
            ),
          ),
          h('span.mn-item-amount',
            h('strong.mn-num', yen(jpyOf(e))),
            foreign ? h('small.mn-num', fmtForeign(e.amount, e.currency)) : null,
          ),
        ),
      );
    }

    // ---------- 精算 ----------
    function settlementText(res) {
      const lines = [
        t('【{title}】お金の精算', { title: trip.title || t('旅') }),
        t('合計 {amount}（{n}件）', { amount: yen(res.total), n: expenses.length }),
        '', t('■ 立て替え / 負担'),
      ];
      for (const b of res.balances) {
        const diff = b.net > 0 ? t('受け取り {amount}', { amount: yen(b.net) }) : b.net < 0 ? t('支払い {amount}', { amount: yen(-b.net) }) : '±0';
        lines.push(t('{name}: 立替 {paid} / 負担 {owed}（{diff}）', { name: nameOf(b.id), paid: yen(b.paid), owed: yen(b.owed), diff }));
      }
      lines.push('', t('■ 精算'));
      if (res.transfers.length) for (const tf of res.transfers) lines.push(`${nameOf(tf.from)} → ${nameOf(tf.to)} ${yen(tf.amount)}`);
      else lines.push(t('精算は不要です'));
      const rates = ratesText();
      if (rates) lines.push('', rates);
      return lines.join('\n');
    }

    /** 使った外貨のレート（「レート: 1 USD = 150円 / …」）。なければ '' */
    function ratesText() {
      const used = currencies().filter((c) => expenses.some((e) => e.currency === c.code));
      return used.length ? t('レート: {list}', { list: used.map((c) => t('1 {code} = {rate}円', { code: c.code, rate: fmtNum(c.rate) })).join(' / ') }) : '';
    }

    async function copySettlement(res) {
      const text = settlementText(res);
      if (await copyText(text)) toast(t('精算結果をコピーしました'));
      else {
        const ta = h('textarea.mn-copy-area', { readOnly: true, rows: 10, value: text });
        openModal({ title: t('精算結果'), content: h('div.form', h('p.muted', t('自動でコピーできませんでした。下の文章を長押し（または選択）してコピーしてください。')), ta), actions: [{ label: t('閉じる'), primary: true }] });
        setTimeout(() => { ta.focus(); ta.select(); }, 50);
      }
    }

    function renderSettle() {
      settleEl.hidden = !isGroup();
      if (!isGroup()) { settleEl.replaceChildren(); return; }
      const res = settle(members(), expenses, currencies());
      settleEl.replaceChildren(
        h('div.mn-card-head', h('h3', t('精算（割り勘）'))),
        h('h4.mn-sub', t('それぞれの立て替えと負担')),
        h('ul.mn-bal', res.balances.map((b) => {
          const m = memberOf(b.id);
          return h('li', { style: { '--mc': colorVar(m?.color) } },
            h('span.mn-bal-name', h('i.mn-dot'), m?.name),
            h('span.mn-bal-fig.muted', t('立替 {paid}・負担 {owed}', { paid: yen(b.paid), owed: yen(b.owed) })),
            h('span.mn-bal-net' + (b.net > 0 ? '.plus' : b.net < 0 ? '.minus' : ''),
              h('small', b.net > 0 ? t('受け取る') : b.net < 0 ? t('払う') : t('精算なし')),
              h('strong.mn-num', b.net > 0 ? yen(b.net) : b.net < 0 ? yen(-b.net) : '±0')),
          );
        })),
        h('h4.mn-sub', t('だれが・だれに・いくら払う？')),
        res.transfers.length
          ? h('ul.mn-transfers', res.transfers.map((tf) => h('li',
            h('span.mn-tr-line', { 'aria-label': t('{from}が{to}に{amount}払う', { from: nameOf(tf.from), to: nameOf(tf.to), amount: yen(tf.amount) }) },
              h('span.mn-tr-who', { style: { '--mc': colorVar(memberOf(tf.from)?.color) } }, h('i.mn-dot'), nameOf(tf.from)),
              h('span.mn-tr-arrow', { 'aria-hidden': 'true' }, icon('forward', 16)),
              h('span.mn-tr-who', { style: { '--mc': colorVar(memberOf(tf.to)?.color) } }, h('i.mn-dot'), nameOf(tf.to)),
              h('strong.mn-num.mn-tr-amt', yen(tf.amount))),
            h('button.icon-btn.mn-tr-copy', {
              type: 'button', title: t('金額をコピー'), 'aria-label': t('{amount} 円をコピー', { amount: fmtNum(tf.amount) }),
              onclick: async () => {
                if (await copyText(String(tf.amount))) toast(t('{amount} をコピーしました', { amount: fmtNum(tf.amount) }));
                else toast(t('コピーできませんでした'));
              },
            }, icon('copy', 16)),
          )))
          : h('p.mn-status' + (res.total ? '.mn-ok' : ''), res.total ? [icon('check', 16), t('精算は不要です（全員ぴったり）')] : t('支出を記録すると、だれがだれにいくら払えばよいか表示されます。')),
        // PayPay はアプリを開くだけ（金額や相手は入らない）。スマホなどタッチ端末のみ
        res.transfers.length && matchMedia('(pointer: coarse)').matches
          ? h('p.mn-paypay', h('a.mn-paypay-link', { href: 'paypay://' }, t('PayPay を開く')),
            h('span.hint', t('金額をコピーしてから PayPay で送金してください')))
          : null,
        res.total ? h('div.mn-share-btns',
          h('button.btn.small.mn-tool', { onclick: () => shareSettlement(res) }, icon('share', 14), t('精算結果を画像で送る')),
          h('button.btn.small.mn-tool', { onclick: () => copySettlement(res) }, icon('copy', 14), t('文章でコピー')),
        ) : null,
        h('p.hint', t('各支出を円に換算して「だれの分？」の人数で等分します（端数の1円は支払った人が負担）。')),
      );
    }

    /** 精算結果の画像データ（drawSettlementCard 用） */
    function settlementCardData(res) {
      return {
        title: trip.title || t('旅'),
        total: res.total,
        count: expenses.length,
        dateText: new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long', day: 'numeric' }).format(new Date()),
        balances: res.balances.map((b) => ({ name: nameOf(b.id), color: memberOf(b.id)?.color, paid: b.paid, owed: b.owed, net: b.net })),
        transfers: res.transfers.map((t) => ({
          from: nameOf(t.from), to: nameOf(t.to), fromColor: memberOf(t.from)?.color, toColor: memberOf(t.to)?.color, amount: t.amount,
        })),
        rates: ratesText(),
      };
    }

    let sharing = false;
    async function shareSettlement(res) {
      if (sharing) return;
      sharing = true;
      try {
        const blob = await drawSettlementCard(settlementCardData(res));
        if (!alive) return;
        previewShare(openModal, {
          title: t('精算結果を画像で送る'), blobs: [blob], fileBase: t('精算-{name}', { name: safeName(trip.title) }),
          shareTitle: t('{title} の精算', { title: trip.title || t('旅') }),
          hint: t('写真は使わず文字だけの画像です。位置情報は含まれません。'),
        });
      } catch {
        toast(t('画像を作れませんでした'));
      } finally { sharing = false; }
    }

    // ---------- メンバー管理 ----------
    function usageOf(id) {
      return expenses.filter((e) => e.payerId === id || (e.splitWith || []).includes(id)).length;
    }

    function editMembers() {
      let rows = members().map((m) => ({ ...m }));
      const list = h('div.mn-mem-list');
      const msg = h('p.error.mn-msg', { hidden: true });
      const showMsg = (s) => { msg.textContent = s; msg.hidden = !s; };

      function paint() {
        list.replaceChildren(...rows.map((r) => h('div.mn-mem-row', { style: { '--mc': colorVar(r.color) } },
          h('div.mn-mem-top',
            h('i.mn-dot.big'),
            h('input', { type: 'text', value: r.name, maxLength: 20, placeholder: t('名前'), 'aria-label': t('名前'), oninput: (e) => { r.name = e.target.value; } }),
            h('button.icon-btn.mn-del', {
              type: 'button', 'aria-label': t('{name} を削除', { name: r.name || t('メンバー') }), title: t('削除'),
              onclick: () => {
                if (rows.length <= 1) { showMsg(t('メンバーは1人以上必要です。')); return; }
                const n = usageOf(r.id);
                if (n) { showMsg(t('「{name}」は {n}件の支出（払った人・割り勘の相手）に使われているため削除できません。先にその支出を編集してください。', { name: r.name, n })); return; }
                rows = rows.filter((x) => x !== r); showMsg(''); paint();
              },
            }, icon('trash', 16)),
          ),
          h('div.mn-swatches', { role: 'radiogroup', 'aria-label': t('色') }, COLORS.map((c) => h('button.mn-swatch' + (r.color === c ? '.on' : ''), {
            type: 'button', role: 'radio', 'aria-checked': r.color === c ? 'true' : 'false', 'aria-label': c, style: { '--mc': colorVar(c) },
            onclick: () => { r.color = c; paint(); },
          }))),
        )));
      }
      const addRow = () => {
        const used = new Set(rows.map((r) => r.color));
        rows.push({ id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: '', color: COLORS.find((c) => !used.has(c)) || COLORS[rows.length % COLORS.length] });
        showMsg(''); paint();
        list.lastElementChild?.querySelector('input')?.focus();
      };
      paint();
      openModal({
        title: t('メンバー'),
        content: h('div.form', h('p.muted.mn-small', t('一緒に旅する人を登録すると、立て替えと割り勘の精算ができます。1人なら支出の記録だけのシンプル表示になります。')),
          list, h('button.btn.small.mn-add-mem', { type: 'button', onclick: addRow }, icon('plus', 14), t('メンバーを追加')), msg),
        actions: [
          { label: t('キャンセル') },
          {
            label: t('保存'), primary: true, onClick: async () => {
              rows.forEach((r) => { r.name = r.name.trim(); });
              if (rows.some((r) => !r.name)) { showMsg(t('名前が空のメンバーがいます。')); return false; }
              if (new Set(rows.map((r) => r.name)).size !== rows.length) { showMsg(t('同じ名前のメンバーがいます。')); return false; }
              await saveTrip({ members: rows.map(({ id, name, color }) => ({ id, name, color })) });
              toast(t('メンバーを保存しました'));
            },
          },
        ],
      });
    }

    // ---------- 通貨管理 ----------
    function editCurrencies() {
      let rows = currencies().map((c) => ({ ...c, rate: String(c.rate) }));
      const list = h('div.mn-cur-list');
      const msg = h('p.error.mn-msg', { hidden: true });
      const showMsg = (s) => { msg.textContent = s; msg.hidden = !s; };
      const presetSel = h('select', { 'aria-label': t('通貨を選ぶ') });
      const codeIn = h('input', { type: 'text', maxLength: 3, placeholder: t('コード（例: VND）'), 'aria-label': t('通貨コード'), autocapitalize: 'characters' });

      function paint() {
        list.replaceChildren(...(rows.length ? rows.map((r) => h('div.mn-cur-row',
          h('strong.mn-cur-code', r.code, currencyName(r.code) ? h('small.muted', currencyName(r.code)) : null),
          h('label.mn-rate', h('span', `1 ${r.code} =`),
            h('input', { type: 'text', inputMode: 'decimal', value: r.rate, 'aria-label': t('{code} のレート（円）', { code: r.code }), oninput: (e) => { r.rate = e.target.value; } }),
            h('span', t('円'))),
          h('button.icon-btn.mn-del', {
            type: 'button', 'aria-label': t('{name} を削除', { name: r.code }), title: t('削除'),
            onclick: () => {
              const n = expenses.filter((e) => e.currency === r.code).length;
              if (n) { showMsg(t('{code} は {n}件の支出で使われているため削除できません。レートの変更はできます。', { code: r.code, n })); return; }
              rows = rows.filter((x) => x !== r); showMsg(''); paint();
            },
          }, icon('trash', 16)),
        )) : [h('p.muted.mn-small', t('まだ外貨はありません。海外旅行なら下から追加してください。'))]));
        const have = new Set(rows.map((r) => r.code));
        presetSel.replaceChildren(h('option', { value: '' }, t('よく使う通貨から選ぶ')),
          ...PRESETS.filter(([c]) => !have.has(c)).map(([c, n]) => h('option', { value: c }, `${c} ${n}`)));
      }
      const add = (code) => {
        code = (code || '').trim().toUpperCase();
        if (!/^[A-Z]{3}$/.test(code)) { showMsg(t('通貨コードはアルファベット3文字で入力してください（例: USD）。')); return; }
        if (code === 'JPY') { showMsg(t('円（JPY）は基本の通貨なので追加不要です。')); return; }
        if (rows.some((r) => r.code === code)) { showMsg(t('{code} はすでに追加されています。', { code })); return; }
        rows.push({ code, rate: '' }); showMsg(''); paint(); codeIn.value = '';
        list.querySelector('.mn-cur-row:last-child input')?.focus();
      };
      presetSel.onchange = () => { if (presetSel.value) add(presetSel.value); };
      codeIn.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); add(codeIn.value); } };
      paint();
      openModal({
        title: t('通貨とレート'),
        content: h('div.form',
          h('p.muted.mn-small', t('基本の通貨は円です。外貨で払った支出は、ここで決めたレートで円に換算して集計・精算します。')),
          list,
          h('div.mn-cur-add', presetSel, h('div.mn-cur-free', codeIn, h('button.btn.small', { type: 'button', onclick: () => add(codeIn.value) }, icon('plus', 14), t('追加')))),
          msg),
        actions: [
          { label: t('キャンセル') },
          {
            label: t('保存'), primary: true, onClick: async () => {
              const out = [];
              for (const r of rows) {
                const rate = parseAmount(r.rate);
                if (!Number.isFinite(rate) || rate <= 0) { showMsg(t('{code} のレート（1 {code} が何円か）を入力してください。', { code: r.code })); return false; }
                out.push({ code: r.code, rate });
              }
              await saveTrip({ currencies: out });
              toast(t('通貨を保存しました'));
            },
          },
        ],
      });
    }

    async function saveTrip(patch) {
      const saved = await db.put('trips', { ...trip, ...patch });
      Object.assign(trip, saved);
      await ctx.refreshTrip?.();
      if (!alive) return;
      renderAll();
    }

    // ---------- 描画 ----------
    function renderHead() {
      const n = expenses.length;
      headInfo.textContent = n ? t('{n}件・{amount}', { n, amount: yen(totalJPY(expenses, currencies())) }) : '';
    }
    function renderData() {
      if (!alive) return;
      renderHead(); renderSummary(); renderList(); renderSettle();
    }
    function renderAll() {
      if (!alive) return;
      renderMembersBar(); renderAdd(); renderData();
    }

    // 他の画面（計画タブの費用・別タブ）での変更を反映
    const off = onChange((store, obj) => {
      if (!alive) return;
      if (store === 'trips' && obj.id !== tripId) return;
      if (!['expenses', 'plans', 'trips'].includes(store)) return;
      if (store !== 'trips' && obj.tripId && obj.tripId !== tripId) return;
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(async () => {
        const sig = JSON.stringify([trip.members, trip.currencies]);
        const [ex, pl, t] = await Promise.all([db.byTrip('expenses', tripId), db.byTrip('plans', tripId), db.get('trips', tripId)]);
        if (!alive) return;
        expenses = ex; plans = pl;
        if (t) Object.assign(trip, t);
        if (sig !== JSON.stringify([trip.members, trip.currencies])) renderAll(); else renderData();
      }, 80);
    });

    renderAll();

    return () => {
      alive = false;
      off();
      clearTimeout(reloadTimer);
      currentModal?.close();
    };
  },
};
