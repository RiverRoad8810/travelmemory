// 旅アルバム: 1 ページ（1080×1350）を canvas に描くレンダラー。
// テーマ（classic / film / magazine / pop）ごとのレイアウトと、和文組版（禁則・縦書き・字間）を自前で持つ。
import { getSpec, FONT_FACES } from './themes.js';
import { t as tt, lang, locale, cjkFallback, fmtNum } from '../../i18n.js'; // t はローカル変数名と重なるので tt
import { fmtDate } from '../../ui.js';

export const PAGE_W = 1080, PAGE_H = 1350;

// 版面（全テーマ共通・全ページ同じ）: 外側 96px、下 120px
const L = 96, R_ = 984, TOP = 96, BOT = 1230, CW = R_ - L, CH = BOT - TOP, GAP = 20;
const HEAD_Y = 62;   // 柱（ランニングヘッド）のベースライン ※上マージン内
const FOLIO_Y = 1292; // ノンブルのベースライン ※下マージン内
const ASC = 0.86;    // 和文の字面上端（ベースラインからの比率）

// ---- 表示言語ごとの組版
// 縦書きは日本語・中国語のみ。英語・韓国語は横書きにして、改行は単語の区切りで行う
const VERT = lang === 'ja' || lang === 'zh-Hant' || lang === 'zh-Hans';
const WORDS = lang === 'en' || lang === 'ko';
/** 字間の倍率（欧文・ハングルは和文ほど字間を空けない） */
const TRK = lang === 'en' ? 0.35 : lang === 'ko' ? 0.5 : 1;
// 中国語・韓国語では同梱の日本語フォントを英数字だけに使い（unicode-range で別名登録）、
// 漢字・ハングルは端末の中国語・韓国語フォントで描く（日本の字形・欠字を避ける）
const LATIN_ONLY = lang === 'zh-Hant' || lang === 'zh-Hans' || lang === 'ko';
const LATIN_RANGE = 'U+0000-024F, U+02B0-02FF, U+2000-206F, U+20A0-20CF, U+2100-214F, U+2190-21FF';
const famOf = (f) => (LATIN_ONLY ? `${f.family} TM Latin` : f.family);
const SERIF_EN = 'Georgia, "Times New Roman"';
/** 読み込みが終わらなくても描画を止めない */
const within = (p, ms = 6000) => Promise.race([p, new Promise((r) => setTimeout(r, ms))]);

// ============================================================ フォント・テクスチャ
const faceLoads = new Map();
function ensureFace(key) {
  if (faceLoads.has(key)) return faceLoads.get(key);
  const f = FONT_FACES[key];
  const p = (async () => {
    try {
      const fam = famOf(f);
      const has = [...document.fonts].some((ff) => ff.family.replace(/["']/g, '') === fam
        && String(ff.weight) === String(f.weight) && ff.status !== 'error');
      if (!has) {
        const url = new URL(`../../../fonts/${f.file}`, import.meta.url);
        const desc = { weight: String(f.weight), style: 'normal' };
        if (LATIN_ONLY) desc.unicodeRange = LATIN_RANGE;
        const face = new FontFace(fam, `url("${url.href}") format("woff2")`, desc);
        document.fonts.add(face);
        await within(face.load());
      }
      await within(document.fonts.load(`${f.weight} 32px "${fam}"`, LATIN_ONLY || lang === 'en' ? 'Aa1' : '旅あA1')); // i18n-ok（フォントの見本）
    } catch (e) { console.warn('[book] font', f.family, e); }
  })();
  faceLoads.set(key, p);
  return p;
}

let noiseCanvas = null;
/** 単色ノイズ（256px、一度だけ生成して使い回す） */
function getNoise() {
  if (noiseCanvas) return noiseCanvas;
  const N = 256, c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d'), d = g.createImageData(N, N);
  let s = 0x2f6b9d1;
  for (let i = 0; i < d.data.length; i += 4) {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    const v = (s >>> 0) & 255;
    d.data[i] = d.data[i + 1] = d.data[i + 2] = v; d.data[i + 3] = 255;
  }
  g.putImageData(d, 0, 0);
  return (noiseCanvas = c);
}

const prepared = new Map();
/** テーマのフォントとテクスチャを用意する（何度呼んでもよい） */
export function prepareTheme(themeId) {
  const T = getSpec(themeId);
  if (!prepared.has(T.id)) {
    prepared.set(T.id, (async () => {
      await Promise.all(T.faces.map(ensureFace));
      if (T.noise || T.grain) getNoise();
    })());
  }
  return prepared.get(T.id);
}

// ============================================================ 画像キャッシュ
const imageCache = new Map(); // `${id}|${tier}` -> Promise<ImageBitmap|null>
const CAP = { full: 2400, mid: 1200 };

export function clearImageCache() {
  const seen = new Set();
  for (const p of imageCache.values()) {
    p.then((b) => { if (b && !seen.has(b)) { seen.add(b); b.close?.(); } }).catch(() => {});
  }
  imageCache.clear();
}

function tierFor(scale) { return scale <= 0.3 ? 'thumb' : scale < 1 ? 'mid' : 'full'; }

function getImage(media, tier) {
  const key = `${media.id}|${tier}`;
  if (!imageCache.has(key)) imageCache.set(key, decodeImage(media, tier).catch(() => null));
  return imageCache.get(key);
}

async function resizeBitmap(bmp, cap) {
  const s = cap / Math.max(bmp.width, bmp.height);
  if (s >= 1) return bmp;
  return createImageBitmap(bmp, { resizeWidth: Math.max(1, Math.round(bmp.width * s)), resizeHeight: Math.max(1, Math.round(bmp.height * s)), resizeQuality: 'high' });
}

async function decodeImage(media, tier) {
  if (tier === 'thumb') {
    if (media.thumb) {
      try {
        const b = await createImageBitmap(media.thumb);
        if (Math.max(b.width, b.height) >= 320) return b;
        b.close?.();
      } catch { /* 下へ */ }
    }
    const mid = await getImage(media, 'mid');
    return mid ? resizeBitmap(mid, 480) : null;
  }
  if (tier === 'mid' && imageCache.has(`${media.id}|full`)) {
    const full = await imageCache.get(`${media.id}|full`);
    if (full) return resizeBitmap(full, CAP.mid);
  }
  const cap = CAP[tier];
  if (media.type === 'video') {
    const fr = await videoFrame(media.blob);
    if (fr) return resizeBitmap(fr, cap);
    return media.thumb ? createImageBitmap(media.thumb) : null;
  }
  if (!media.blob) return media.thumb ? createImageBitmap(media.thumb) : null;
  const { width: w, height: h } = media;
  let opts;
  // 片方の辺だけ指定するので、EXIF の回転で縦横が入れ替わっても歪まない
  if (w && h && Math.max(w, h) > cap) opts = w >= h ? { resizeWidth: cap, resizeQuality: 'high' } : { resizeHeight: cap, resizeQuality: 'high' };
  let bmp = opts ? await createImageBitmap(media.blob, opts) : await createImageBitmap(media.blob);
  if (Math.max(bmp.width, bmp.height) > cap * 1.05) { const r = await resizeBitmap(bmp, cap); bmp.close?.(); bmp = r; }
  return bmp;
}

/** 動画の 1 フレーム（1 秒目あたり）を ImageBitmap に。失敗したら null */
function videoFrame(blob) {
  if (!blob) return Promise.resolve(null);
  return new Promise((resolve) => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(blob);
    let done = false;
    const finish = (r) => { if (done) return; done = true; clearTimeout(t); v.removeAttribute('src'); v.load?.(); URL.revokeObjectURL(url); resolve(r); };
    const t = setTimeout(() => finish(null), 6000);
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    v.onloadedmetadata = () => { v.currentTime = Math.min(1, (v.duration || 2) / 3); };
    v.onseeked = () => { createImageBitmap(v).then(finish, () => finish(null)); };
    v.onerror = () => finish(null);
    v.src = url;
  });
}

// ============================================================ 汎用描画
function rgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
function setFont(R, role, size) {
  const r = R.T[role], f = FONT_FACES[r.face];
  const kind = r.fallback === 'serif' ? 'serif' : 'sans';
  // 日本語: 同梱フォント / 英語: 同梱フォントの欧文 → システムのセリフ / 中国語・韓国語: 同梱の英数字 → 端末の明朝・ゴシック
  const extra = lang === 'en' ? (kind === 'serif' ? ', ' + SERIF_EN : '') : cjkFallback(kind);
  R.g.font = `${f.weight} ${size}px "${famOf(f)}"${extra}, ${r.fallback}`;
}
function rrect(g, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
function hline(g, x1, x2, y, color, w = 1) { g.fillStyle = color; g.fillRect(x1, y - w / 2, x2 - x1, w); }
function vline(g, x, y1, y2, color, w = 1) { g.fillStyle = color; g.fillRect(x - w / 2, y1, w, y2 - y1); }
function noiseFill(R, x, y, w, h, alpha) {
  const g = R.g;
  g.save();
  g.globalAlpha = alpha;
  g.fillStyle = g.createPattern(getNoise(), 'repeat');
  g.fillRect(x, y, w, h);
  g.restore();
}

// ---- 文字（字間は 1 文字ずつ配置して実装：全ブラウザで同じ結果になる）
const wCache = new Map();
function cw(g, ch) {
  const k = g.font + '\u0001' + ch;
  let w = wCache.get(k);
  if (w === undefined) {
    if (wCache.size > 30000) wCache.clear();
    w = g.measureText(ch).width; wCache.set(k, w);
  }
  return w;
}
function tw(g, s, tr = 0) {
  let w = 0, n = 0;
  for (const ch of s) { w += cw(g, ch); n++; }
  return n ? w + tr * (n - 1) : 0;
}
function text(g, s, x, y, tr = 0, align = 'left') {
  s = String(s ?? '');
  if (!s) return 0;
  const w = tw(g, s, tr);
  let cx = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
  g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  for (const ch of s) { g.fillText(ch, cx, y); cx += cw(g, ch) + tr; }
  return w;
}

// ---- 和文の行分割（禁則つき）
const NO_START = new Set([...'、。，．,.!?！？)）]］}｝」』】〕〉》〙ーｰ－・:;：；…‥ゝゞヽヾ々〻ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶ〜～%％']); // i18n-ok（組版用の文字表 / 保存データのカテゴリ）
const NO_END = new Set([...'(（[［{｛「『【〔〈《〘']); // i18n-ok（組版用の文字表 / 保存データのカテゴリ）
const HANG = new Set([...'、。，．,.']);
const isSpace = (t) => /^\s+$/.test(t) && t !== '\n';

function tokenize(s) {
  s = String(s ?? '').replace(/\r/g, '');
  // 英語・韓国語: 空白で区切った語を 1 単位にする（かな・漢字だけは 1 文字ずつ）。長すぎる語は wrap() が文字で割る
  if (WORDS) return s.match(/[^\s぀-ヿ㐀-鿿豈-﫿]+|\n|[^\S\n]+|./gu) || [];
  return s.match(/[A-Za-z0-9][A-Za-z0-9'’.,:\-/&%]*|\n|[^\S\n]+|./gu) || [];
}
function wrap(g, s, maxW, tr = 0) {
  const lines = [];
  let cur = [], curW = 0;
  const join = (arr) => arr.join('');
  const push = () => { while (cur.length && isSpace(cur[cur.length - 1])) cur.pop(); lines.push(join(cur)); cur = []; curW = 0; };
  const toks = tokenize(s);
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i];
    if (tok === '\n') { push(); continue; }
    if (!cur.length && isSpace(tok)) continue;
    const tkw = tw(g, tok, tr);
    if (tkw > maxW && tok.length > 1) { toks.splice(i, 1, ...Array.from(tok)); i--; continue; } // 長すぎる英単語は文字で割る
    const nw = cur.length ? curW + tr + tkw : tkw;
    if (nw <= maxW || !cur.length) { cur.push(tok); curW = nw; continue; }
    if (isSpace(tok)) { push(); continue; }
    // ぶら下げ: 句読点 1 文字だけなら行末にはみ出させる
    if (HANG.has(tok) && nw - maxW <= tkw) { cur.push(tok); curW = nw; push(); continue; }
    let carry = [tok];
    // 追い出し: 行頭禁則（次の行頭に来る文字）があれば前の文字ごと送る
    while (cur.length > 1 && NO_START.has(Array.from(carry[0])[0])) carry.unshift(cur.pop());
    // 行末禁則
    while (cur.length > 1 && NO_END.has(Array.from(cur[cur.length - 1]).pop())) carry.unshift(cur.pop());
    push();
    while (carry.length && isSpace(carry[0])) carry.shift();
    cur = carry; curW = tw(g, join(cur), tr);
  }
  if (cur.length) push();
  return lines.length ? lines : [''];
}
function clampLines(g, lines, maxLines, maxW, tr) {
  if (lines.length <= maxLines) return lines;
  const out = lines.slice(0, maxLines);
  let last = Array.from(out[maxLines - 1]);
  while (last.length && tw(g, last.join('') + '…', tr) > maxW) last.pop();
  while (last.length && /[\s、。・,.]/.test(last[last.length - 1])) last.pop();
  out[maxLines - 1] = last.join('') + '…';
  return out;
}
/** 見出し用: 「・」・読点・空白の区切りを優先して改行（語の途中で割らない）。入らない句だけ文字で割る */
function wrapPhrase(g, s, maxW, tr = 0) {
  const parts = String(s ?? '').match(/[^・、，,\s／/]+[・、，,\s／/]*|[・、，,\s／/]+/gu);
  if (!parts || parts.length < 2) return wrap(g, s, maxW, tr);
  const lines = [];
  let cur = '';
  for (const p of parts) {
    const cand = cur + p;
    if (!cur || tw(g, cand.trimEnd(), tr) <= maxW) { cur = cand; continue; }
    lines.push(cur.trimEnd()); cur = p;
  }
  if (cur) lines.push(cur.trimEnd());
  return lines.flatMap((l) => (tw(g, l, tr) > maxW ? wrap(g, l, maxW, tr) : [l]));
}
/** 最小幅で同じ行数になる幅を探して行長をそろえる（見出し用） */
function balance(g, s, maxW, tr, n, fn = wrap) {
  if (n < 2) return fn(g, s, maxW, tr);
  let lo = maxW * 0.5, hi = maxW;
  for (let k = 0; k < 9; k++) {
    const mid = (lo + hi) / 2;
    if (fn(g, s, mid, tr).length <= n) hi = mid; else lo = mid;
  }
  return fn(g, s, hi, tr);
}
/**
 * 大きい順にサイズを試し、maxLines 行に収まる最大サイズを返す
 * track は em 単位。収まらなければ最小サイズで省略記号を付ける
 */
function fit(R, role, s, { max, min, maxW, maxLines = 1, track = 0, step = 2, bal = false }) {
  const g = R.g, fn = bal ? wrapPhrase : wrap;
  track *= TRK;
  for (let size = max; size >= min; size -= step) {
    setFont(R, role, size);
    const tr = track * size;
    const lines = fn(g, s, maxW, tr);
    if (lines.length <= maxLines) return { size, tr, lines: bal ? balance(g, s, maxW, tr, lines.length, fn) : lines };
  }
  setFont(R, role, min);
  const tr = track * min;
  return { size: min, tr, lines: clampLines(g, fn(g, s, maxW, tr), maxLines, maxW, tr) };
}
function lines1(R, role, size, s, maxW, track = 0, maxLines = 1) {
  setFont(R, role, size);
  const tr = track * TRK * size;
  return { size, tr, lines: clampLines(R.g, wrap(R.g, s, maxW, tr), maxLines, maxW, tr) };
}
/** 1 行に収める: 幅に入らなければ 0.8 倍まで縮め、それでも入らなければ末尾を「…」にする。{ size, s } を返す */
function fitLine(R, role, size, s, maxW, trackEm = 0) {
  s = String(s ?? '');
  const min = Math.max(12, Math.round(size * 0.8));
  let sz = size;
  setFont(R, role, sz);
  while (maxW && sz > min && tw(R.g, s, sz * trackEm) > maxW) { sz -= 1; setFont(R, role, sz); }
  if (maxW && tw(R.g, s, sz * trackEm) > maxW) {
    const a = Array.from(s);
    while (a.length && tw(R.g, a.join('') + '…', sz * trackEm) > maxW) a.pop();
    s = a.join('').trimEnd() + '…';
  }
  return { size: sz, s };
}
/** 区切り（日本語は中黒） */
const DOT = lang === 'ja' ? '  ・  ' : '  ·  '; // i18n-ok
function drawLines(R, t, x, y, lh, align = 'left') {
  t.lines.forEach((ln, i) => text(R.g, ln, x, y + i * lh, t.tr, align));
  return y + (t.lines.length - 1) * lh; // 最終行のベースライン
}

// ---- 縦書き（1 文字ずつ上から下へ）
const V_ROT = new Set([...'ー－―—–-…‥〜～()（）[]［］{}｛｝「」『』【】〔〕〈〉《》<>＜＞=＝:：;；|｜→←']); // i18n-ok（組版用の文字表 / 保存データのカテゴリ）
const V_PUNCT = new Set([...'、。，．']);
const V_SMALL = new Set([...'ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ']); // i18n-ok（組版用の文字表 / 保存データのカテゴリ）
function vTextHeight(s, size, tr) {
  let h = 0;
  for (const ch of s) h += (/\s/.test(ch) ? size * 0.5 : size) + tr;
  return Math.max(0, h - tr);
}
/** 縦書きを (cx = 列の中心, top) から描く。高さを返す */
function vtext(g, s, cx, top, size, tr = 0) {
  g.textAlign = 'center'; g.textBaseline = 'middle';
  let y = top;
  for (const ch of String(s ?? '')) {
    if (/\s/.test(ch)) { y += size * 0.5 + tr; continue; }
    const cy = y + size / 2;
    if (V_ROT.has(ch) || /[A-Za-z0-9]/.test(ch)) {
      g.save(); g.translate(cx, cy); g.rotate(Math.PI / 2); g.fillText(ch, 0, 0); g.restore();
    } else if (V_PUNCT.has(ch)) {
      g.fillText(ch, cx + size * 0.6, cy - size * 0.58);
    } else if (V_SMALL.has(ch)) {
      g.fillText(ch, cx + size * 0.1, cy - size * 0.1);
    } else {
      g.fillText(ch, cx, cy);
    }
    y += size + tr;
  }
  g.textBaseline = 'alphabetic';
  return y - tr - top;
}

// ---- 線画アイコン（js/ui.js の ICONS から camera, food, train, bed, bag, tag をコピー）
const ICON_D = {
  camera: 'M3 8a2 2 0 0 1 2-2h2l2-3h6l2 3h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8',
  food: 'M4 2v6a3 3 0 0 0 6 0V2M7 2v20M17 22V2c-2.5 1.5-3.5 4.5-3.5 8v4H17',
  train: 'M6 3h12a2 2 0 0 1 2 2v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V5a2 2 0 0 1 2-2zM4 11h16M8 15h.01M16 15h.01M7 21l2-3M17 21l-2-3',
  bed: 'M2 20V5M2 16h20v4M22 16v-4a3 3 0 0 0-3-3h-8v7M6.5 12.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3',
  bag: 'M5 7h14l-1 14H6zM9 10V6a3 3 0 0 1 6 0v4',
  tag: 'M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8zM7.5 7.5h.01',
};
const CAT_ICON = { '観光': 'camera', '食事': 'food', '移動': 'train', '宿泊': 'bed', '買い物': 'bag', 'その他': 'tag', // i18n-ok（組版用の文字表 / 保存データのカテゴリ）
  sight: 'camera', food: 'food', move: 'train', stay: 'bed', shop: 'bag', other: 'tag' };
const iconPaths = {};
function drawIcon(g, cat, x, y, size, color, lw = 1.7) {
  const k = CAT_ICON[cat] || (ICON_D[cat] ? cat : 'tag');
  if (typeof Path2D === 'undefined') return;
  const p = iconPaths[k] || (iconPaths[k] = new Path2D(ICON_D[k]));
  g.save();
  g.translate(x, y); g.scale(size / 24, size / 24);
  g.strokeStyle = color; g.lineWidth = lw; g.lineCap = 'round'; g.lineJoin = 'round';
  g.stroke(p);
  g.restore();
}

// ============================================================ データ整形
const WD_EN = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
/** 日付ラベルの曜日（日本語・英語は英字の大文字 = デザイン、中国語・韓国語は表示言語の短い曜日） */
const WD_FMT = new Intl.DateTimeFormat(locale, { weekday: 'short' });
const wdShort = (d) => (lang === 'ja' || lang === 'en' ? WD_EN[d.getDay()] : WD_FMT.format(d));
// 気分（保存データは日本語。表示するときに t() を通す）。動的キー: 最高 / 楽しい / のんびり / おいしい / 感動 / つかれた / かなしい / さみしい
const MOODS = { best: '最高', fun: '楽しい', relax: 'のんびり', yum: 'おいしい', wow: '感動', tired: 'つかれた', sad: 'かなしい' }; // i18n-ok
const pad2 = (n) => String(n).padStart(2, '0');
function parseYmd(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || '');
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}
function dotDate(ymd) { const d = parseYmd(ymd); return d ? `${pad2(d.getMonth() + 1)}.${pad2(d.getDate())} ${wdShort(d)}` : ''; }
function rangeText(trip) {
  const a = parseYmd(trip?.startDate), b = parseYmd(trip?.endDate);
  if (!a) return '';
  const full = (d) => `${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())}`;
  if (!b || +a === +b) return full(a);
  if (a.getFullYear() !== b.getFullYear()) return `${full(a)} — ${full(b)}`;
  return `${full(a)} — ${pad2(b.getMonth() + 1)}.${pad2(b.getDate())}`;
}
/** 表紙・裏表紙の日付: page.meta.dateRange があれば優先、なければ旅行の日程 */
function rangeOf(R) {
  const d = R.page.meta?.dateRange;
  return d?.start ? { startDate: d.start, endDate: d.end || d.start } : R.trip;
}
function backDate(R) { return R.page.meta?.dateRange?.start ? rangeText(rangeOf(R)) : createdText(R.page); }
const WD_JA = '日月火水木金土'; // i18n-ok（日本語表示専用）
/** 見出し用の日付: 12月16日（水）/ Wed, December 16 など */
function longDate(ymd) {
  const d = parseYmd(ymd);
  if (!d) return '';
  return lang === 'ja' ? `${d.getMonth() + 1}月${d.getDate()}日（${WD_JA[d.getDay()]}）` : fmtDate(d, 'long'); // i18n-ok（日本語表示専用）
}
/** 日の扉の見出し。「n日目」だけの見出しは DAY n と重複するので出さない */
function dayTitle(page) {
  const t = String(page.title || '').trim();
  if (/^(第?\s*[0-9０-９一二三四五六七八九十]+\s*日目)$/.test(t) || /^day\s*\d+$/i.test(t)) return ''; // i18n-ok（「n日目」の判定）
  return page.dayIndex && t === tt('{n}日目', { n: page.dayIndex }) ? '' : t;
}
/** 2 枚とも横長か */
function bothLandscape(R) {
  const ids = (R.page.mediaIds || []).slice(0, 2);
  return ids.length === 2 && ids.every((id) => aspectOf(R, id) >= 1.1);
}
function tripDays(trip) {
  const a = parseYmd(trip?.startDate), b = parseYmd(trip?.endDate);
  return a && b ? Math.round((b - a) / 864e5) + 1 : 0;
}
function money(n, cur = 'JPY') {
  const v = fmtNum(Math.round(Number(n) || 0));
  return cur === 'JPY' ? `¥${v}` : `${cur} ${v}`;
}
function moodLabel(meta) { return tt(MOODS[meta?.mood] || meta?.moodLabel || ''); }

// ============================================================ 写真
function aspectOf(R, id) {
  const b = R.img(id), m = R.media(id);
  if (b) return b.width / b.height;
  if (m?.width && m?.height) return m.width / m.height;
  return 1.5;
}
function captionOf(R, id) {
  const c = R.page.captions;
  if (c && Object.prototype.hasOwnProperty.call(c, id)) return c[id] || '';
  return R.media(id)?.caption || '';
}
/** 焦点を基準に枠いっぱいに切り抜いて描く（歪ませない）。clip は呼び出し側 */
function drawCover(R, id, x, y, w, h) {
  const g = R.g, b = R.img(id);
  if (!b) {
    g.fillStyle = rgba(R.T.ink, 0.08); g.fillRect(x, y, w, h);
    const s = Math.min(w, h) * 0.12;
    drawIcon(g, 'camera', x + w / 2 - s / 2, y + h / 2 - s / 2, s, rgba(R.T.ink, 0.25), 1.4);
    return;
  }
  const [fx, fy] = R.focus(id);
  const s = Math.max(w / b.width, h / b.height);
  const sw = w / s, sh = h / s;
  const sx = Math.min(Math.max(fx * b.width - sw / 2, 0), b.width - sw);
  const sy = Math.min(Math.max(fy * b.height - sh / 2, 0), b.height - sh);
  g.drawImage(b, sx, sy, sw, sh, x, y, w, h);
}
function photo(R, id, x, y, w, h, radius = 0, fx = null) {
  const g = R.g;
  g.save();
  if (radius) { rrect(g, x, y, w, h, radius); g.clip(); } else { g.beginPath(); g.rect(x, y, w, h); g.clip(); }
  drawCover(R, id, x, y, w, h);
  if (fx && R.img(id)) fx(R, x, y, w, h, id);
  g.restore();
}
/** 写真の縦横比に合わせて、箱 (bw×bh) に収まる最大の枠を返す */
function fitBox(aspect, bw, bh) {
  return aspect >= bw / bh ? [bw, bw / aspect] : [bh * aspect, bh];
}
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);

// ============================================================ フィルム
// 色あせ（黒の持ち上げ・彩度 −10%）と粒子
const lumCache = new WeakMap();
/** 平均輝度 0..1（16px に縮小して測る。画像ごとにキャッシュ） */
function lumaOf(bmp) {
  if (!bmp) return 0.5;
  let v = lumCache.get(bmp);
  if (v !== undefined) return v;
  v = 0.5;
  try {
    const c = document.createElement('canvas'); c.width = c.height = 16;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0, 16, 16);
    const d = g.getImageData(0, 0, 16, 16).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    v = sum / (256 * 255);
  } catch { /* 測れなければ中間 */ }
  lumCache.set(bmp, v);
  return v;
}
function filmFx(R, x, y, w, h, id) {
  const g = R.g;
  // 夜景など暗い写真は黒を持ち上げると白っぽく濁るので、暗いほど持ち上げを弱める
  const k = clamp((lumaOf(R.img(id)) - 0.1) / 0.3, 0, 1);
  const lift = 0.15 + 0.85 * k;
  g.globalCompositeOperation = 'saturation'; g.globalAlpha = 0.1; g.fillStyle = '#808080'; g.fillRect(x, y, w, h);
  g.globalCompositeOperation = 'screen'; g.globalAlpha = 1;
  g.fillStyle = `rgb(${Math.round(36 * lift)},${Math.round(30 * lift)},${Math.round(24 * lift)})`; g.fillRect(x, y, w, h);
  g.globalCompositeOperation = 'source-over';
  noiseFill(R, x, y, w, h, R.T.grain * (0.6 + 0.4 * k));
}
// 7 セグメントの日付スタンプ（'26 12 16）
const SEG = { 0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg' };
function stampText(R, id) {
  const m = R.media(id);
  let d = m?.takenAt ? new Date(m.takenAt) : null;
  if (!d || isNaN(d)) d = parseYmd(R.page.day) || parseYmd(R.trip?.startDate);
  if (!d) return '';
  return `'${pad2(d.getFullYear() % 100)} ${pad2(d.getMonth() + 1)} ${pad2(d.getDate())}`;
}
function drawStamp(R, str, xr, yb, h) {
  if (!str) return;
  const g = R.g, dw = h * 0.5, adv = h * 0.78, sp = h * 0.42, ap = h * 0.32, t = h * 0.12, e = t * 0.85, sk = 0.12;
  let total = 0;
  for (const ch of str) total += ch === ' ' ? sp : ch === "'" ? ap : adv;
  total -= adv - dw;
  const segs = [];
  let x = xr - total;
  const P = (px, py) => [x + px + (h - py) * sk, yb - h + py];
  for (const ch of str) {
    if (ch === ' ') { x += sp; continue; }
    if (ch === "'") { segs.push([P(dw * 0.35, 0), P(dw * 0.2, h * 0.24)]); x += ap; continue; }
    const on = SEG[ch] || '';
    const S = {
      a: [[e, 0], [dw - e, 0]], b: [[dw, e], [dw, h / 2 - e]], c: [[dw, h / 2 + e], [dw, h - e]], d: [[e, h], [dw - e, h]],
      e: [[0, h / 2 + e], [0, h - e]], f: [[0, e], [0, h / 2 - e]], g: [[e, h / 2], [dw - e, h / 2]],
    };
    for (const k of on) segs.push([P(...S[k][0]), P(...S[k][1])]);
    x += adv;
  }
  const stroke = () => { g.beginPath(); for (const [[x1, y1], [x2, y2]] of segs) { g.moveTo(x1, y1); g.lineTo(x2, y2); } g.stroke(); };
  g.save();
  g.lineCap = 'round'; g.lineWidth = t;
  g.strokeStyle = R.T.accent; g.shadowColor = rgba(R.T.accent, 0.9); g.shadowBlur = h * 0.5 * R.scale; // shadowBlur は変形の影響を受けない
  g.globalAlpha = 0.85; stroke();
  g.shadowBlur = 0; g.globalAlpha = 1; g.strokeStyle = '#FF9B66'; g.lineWidth = t * 0.55; stroke();
  g.restore();
}

const FILM = {
  paper(R) { const { g, T } = R; g.fillStyle = T.paper; g.fillRect(0, 0, PAGE_W, PAGE_H); noiseFill(R, 0, 0, PAGE_W, PAGE_H, T.noise); },
  label(R, s, x, y, align = 'left', a = 0.6, size = 18, maxW = 0) {
    const f = fitLine(R, 'label', size, s, maxW, 0.2);
    R.g.fillStyle = rgba(R.T.ink, a); return text(R.g, f.s, x, y, f.size * 0.2, align);
  },
  head(R, left, right) {
    if (left) FILM.label(R, left, L, HEAD_Y);
    if (right) FILM.label(R, right, R_, HEAD_Y, 'right');
  },
  folio(R) { FILM.label(R, pad2(R.num), PAGE_W / 2, FOLIO_Y, 'center'); },
  /** 白フチのプリント。外寸 (x,y,w,h)。下フチにキャプションとコマ番号 */
  frame(R, id, x, y, w, h, { stamp = false, no = '', caption = null } = {}) {
    const { g, T } = R, b = T.border, bb = T.borderBottom;
    g.fillStyle = T.frame; g.fillRect(x, y, w, h);
    g.strokeStyle = rgba(T.ink, 0.1); g.lineWidth = 1; g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    const ix = x + b, iy = y + b, iw = w - 2 * b, ih = h - b - bb;
    photo(R, id, ix, iy, iw, ih, 0, filmFx);
    if (stamp) {
      const sh = clamp(iw * 0.042, 20, 36);
      drawStamp(R, stampText(R, id), ix + iw - sh * 0.9, iy + ih - sh * 0.8, sh);
    }
    const by = iy + ih + bb / 2 + 8;
    let noW = 0;
    if (no) noW = FILM.label(R, no, x + w - b, by, 'right', 0.45, 18) + 24;
    const cap = caption ?? captionOf(R, id);
    if (cap) {
      const t = lines1(R, 'head', w < 600 ? 20 : 22, cap, iw - noW, 0.06);
      g.fillStyle = rgba(T.ink, 0.85);
      text(g, t.lines[0], ix, by, t.tr);
    }
    return [ix, iy, iw, ih];
  },
  /** 写真の外寸を内寸の比率から求める */
  outerFor(R, iw, aspect) { return [iw + 2 * R.T.border, iw / aspect + R.T.border + R.T.borderBottom]; },
  no(R, k, n) { return n > 1 ? `${pad2(R.num)}${'ABCD'[k]}` : `No.${pad2(R.num)}`; },
  frames(R, rects) {
    const ids = R.page.mediaIds || [];
    rects.forEach((r, k) => FILM.frame(R, ids[k], ...r, { stamp: k === 0, no: FILM.no(R, k, rects.length) }));
  },
  dayHead(R) { return [R.page.dayIndex ? `DAY ${R.page.dayIndex}` : '', dotDate(R.page.day)].filter(Boolean).join('  ·  '); },

  cover(R) {
    const { g, T, page, trip } = R;
    FILM.head(R, 'TRAVEL MEMORY', String(parseYmd(rangeOf(R)?.startDate)?.getFullYear() || ''));
    const title = page.title || trip?.title || '';
    const t = fit(R, 'head', title, { max: 88, min: 60, maxW: CW, maxLines: 2, track: 0.12, bal: true });
    const lh = t.size * 1.32;
    const metaY = BOT - 4;
    const lastY = metaY - 64;
    const firstY = lastY - (t.lines.length - 1) * lh;
    const blockTop = firstY - t.size * ASC;
    // 写真: 残りの高さに収まる最大のプリント（幅は 792 まで）
    const id = page.mediaIds?.[0];
    const a = clamp(aspectOf(R, id), 0.8, 1.25);
    const availH = blockTop - 72 - (TOP + 8);
    let iw = 792 - 2 * T.border, ih = iw / a;
    if (ih + T.border + T.borderBottom > availH) { ih = availH - T.border - T.borderBottom; iw = ih * a; }
    const [ow, oh] = [iw + 2 * T.border, ih + T.border + T.borderBottom];
    FILM.frame(R, id, (PAGE_W - ow) / 2, TOP + 8 + (availH - oh) / 2, ow, oh, { stamp: true, no: 'No.01' });
    g.fillStyle = T.ink;
    setFont(R, 'head', t.size);
    drawLines(R, t, PAGE_W / 2, firstY, lh, 'center');
    const meta = [page.subtitle || trip?.destination, rangeText(rangeOf(R))].filter(Boolean).join('  ·  ');
    FILM.label(R, meta, PAGE_W / 2, metaY, 'center', 0.7, 20, CW);
  },

  contents(R) {
    const { g, T, page, trip } = R;
    FILM.head(R, 'CONTENTS');
    const t = fit(R, 'head', page.title || trip?.title || '', { max: 56, min: 44, maxW: CW, maxLines: 2, track: 0.1, bal: true });
    g.fillStyle = T.ink;
    let y = drawLines(R, t, L, TOP + t.size * ASC, t.size * 1.35);
    FILM.label(R, contentsSub(page, trip), L, y + 56, 'left', 0.65, 20);
    hline(g, L, L + 48, y + 96, T.accent, 3);
    listRows(R, page.items || [], y + 150, {
      num: (i) => { setFont(R, 'head', 40); g.fillStyle = rgba(T.ink, 0.9); return pad2(i + 1); },
      rule: rgba(T.ink, 0.18), numX: L, textX: L + 120,
    });
  },

  day(R) {
    const { g, T, page } = R;
    const id = page.mediaIds?.[0];
    const title = dayTitle(page);
    const dayTxt = page.dayIndex ? `DAY ${page.dayIndex}` : 'DAY';
    const sub = page.subtitle && page.subtitle !== title ? page.subtitle : '';
    // 文字のかたまりを下マージンに揃えて先に測り、残りを写真に使う
    let t = null, s = null, blockH;
    if (title) {
      t = fit(R, 'head', title, { max: 56, min: 40, maxW: CW, maxLines: 3, track: 0.1, bal: true });
      blockH = 46 + t.size * (ASC + 0.6) + (t.lines.length - 1) * t.size * 1.4;
    } else blockH = 30 + 56 * ASC + 42; // 見出し = DAY n（大）+ 日付
    if (sub) { s = lines1(R, 'head', 26, sub, CW, 0.04, 2); blockH += 64 + (s.lines.length - 1) * 26 * 1.8; }
    let yL; // ラベル行（または見出し行の上の罫）の基準
    if (id) {
      yL = BOT - 6 - blockH;
      const oh = yL - 76 - TOP;
      FILM.frame(R, id, L, TOP, CW, oh, { stamp: true, no: FILM.no(R, 0, 1) });
    } else yL = Math.round((TOP + BOT) / 2 - blockH / 2);
    let last;
    if (title) {
      FILM.label(R, dayTxt, L, yL, 'left', 0.85, 22);
      FILM.label(R, dotDate(page.day), R_, yL, 'right', 0.6, 20);
      hline(g, L, R_, yL + 30, rgba(T.ink, 0.25), 1);
      g.fillStyle = T.ink; setFont(R, 'head', t.size);
      last = drawLines(R, t, L, yL + 46 + t.size * (ASC + 0.6), t.size * 1.4);
    } else {
      hline(g, L, R_, yL, rgba(T.ink, 0.25), 1);
      last = yL + 30 + 56 * ASC + 12;
      setFont(R, 'head', 56); g.fillStyle = T.ink;
      text(g, dayTxt, L, last, 56 * 0.12);
      FILM.label(R, dotDate(page.day), R_, last, 'right', 0.7, 22);
    }
    if (s) { g.fillStyle = rgba(T.ink, 0.75); setFont(R, 'head', 26); last = drawLines(R, s, L, last + 64, 26 * 1.8); }
    if (!id) hline(g, L, L + 48, last + 56, T.accent, 3);
  },

  photo1(R) {
    const { T, page } = R;
    const id = page.mediaIds?.[0];
    FILM.head(R, FILM.dayHead(R));
    if (page.variant === 'full') { FILM.frame(R, id, L, TOP, CW, CH, { stamp: true, no: FILM.no(R, 0, 1) }); return; }
    // 版面いっぱいのプリント。横長は 6:5 まで、縦長は 4:5 まで焦点で切り抜いて余白を減らす
    const a = clamp(aspectOf(R, id), 0.8, 1.2);
    const [iw, ih] = fitBox(a, CW - 2 * T.border, CH - T.border - T.borderBottom);
    const ow = iw + 2 * T.border, oh = ih + T.border + T.borderBottom;
    FILM.frame(R, id, (PAGE_W - ow) / 2, TOP + (CH - oh) * 0.42, ow, oh, { stamp: true, no: FILM.no(R, 0, 1) });
  },
  photo2(R) {
    FILM.head(R, FILM.dayHead(R));
    const w = (CW - GAP) / 2;
    if (R.page.variant === 'stagger') {
      const ow = 620, oh = (CH - 40) / 2;
      FILM.frames(R, [[L, TOP, ow, oh], [R_ - ow, BOT - oh, ow, oh]]);
    } else if (bothLandscape(R)) { // 横長 2 枚は上下に
      const oh = (CH - GAP) / 2;
      FILM.frames(R, [[L, TOP, CW, oh], [L, TOP + oh + GAP, CW, oh]]);
    } else {
      const oh = 800; // 版面の 7 割の高さ（縦長は焦点で切り抜く）
      const y = TOP + (CH - oh) * 0.42;
      FILM.frames(R, [[L, y, w, oh], [L + w + GAP, y, w, oh]]);
    }
  },
  photo3(R) {
    FILM.head(R, FILM.dayHead(R));
    FILM.frames(R, photo3Rects(R.page.variant, 640));
  },
  photo4(R) {
    FILM.head(R, FILM.dayHead(R));
    FILM.frames(R, gridRects());
  },
  // 写真の多いページ: 白フチのプリントを並べる（番号は付けず、最初の 1 枚だけ日付スタンプ）
  photo5(R) { FILM.photoMany(R, 5); },
  photo6(R) { FILM.photoMany(R, 6); },
  photo9(R) {
    FILM.head(R, FILM.dayHead(R));
    const ids = R.page.mediaIds || [];
    contactRects({ x: L, y: TOP + 40, w: CW, h: CH - 40 }, GAP, true).forEach((r, k) => FILM.frame(R, ids[k], ...r, { stamp: k === 0, caption: '' }));
  },
  photoMany(R, n) {
    FILM.head(R, FILM.dayHead(R));
    const ids = R.page.mediaIds || [];
    mosaicRects(R, n, { x: L, y: TOP, w: CW, h: CH }, GAP, R.num % 2 === 0).forEach((r, k) => FILM.frame(R, ids[k], ...r, { stamp: k === 0, caption: '' }));
  },

  journal(R) {
    const { g, T, page } = R;
    FILM.head(R, FILM.dayHead(R));
    const id = page.mediaIds?.[0], meta = page.meta || {};
    const body = page.text || '';
    if (id) {
      const [ow, oh] = FILM.outerFor(R, 600 - 2 * T.border, 4 / 3);
      FILM.frame(R, id, L, TOP, ow, oh, { stamp: true, no: FILM.no(R, 0, 1) });
      // 右の余白に時刻・場所・気分
      const x = L + ow + 48, mw = R_ - x;
      const yb = TOP + oh - T.borderBottom;
      setFont(R, 'head', 56); g.fillStyle = T.ink;
      if (meta.time) text(g, meta.time, x, yb - 96, 56 * 0.06);
      if (meta.place) { const p = lines1(R, 'head', 26, meta.place, mw, 0.06, 1); g.fillStyle = rgba(T.ink, 0.85); drawLines(R, p, x, yb - 40, 0); }
      if (moodLabel(meta)) FILM.label(R, moodLabel(meta), x, yb, 'left', 0.6, 20, mw);
      const top0 = TOP + oh + 96;
      const t = fitBody(R, body, CW, BOT - top0, 58, 36);
      const bh = (t.lines.length - 1) * t.size * 1.8 + t.size;
      const top = top0 + Math.max(0, (BOT - top0 - bh) * 0.2);
      g.fillStyle = T.ink;
      drawLines(R, t, L, top + t.size * ASC, t.size * 1.8);
    } else {
      const metaY = BOT - 4;
      const t = fitBody(R, body, CW, metaY - 110 - 330, 46, 38);
      const bh = (t.lines.length - 1) * t.size * 1.8 + t.size;
      const top = Math.max(330, Math.round((TOP + metaY - 60) / 2 - bh / 2));
      setFont(R, 'head', 120); g.fillStyle = T.accent;
      text(g, lang === 'ja' || lang === 'zh-Hant' ? '「' : '“', L - 24, top - 36);
      setFont(R, 'head', t.size); g.fillStyle = T.ink;
      drawLines(R, t, L, top + t.size * ASC, t.size * 1.8);
      hline(g, L, R_, metaY - 44, rgba(T.ink, 0.25), 1);
      FILM.label(R, [meta.time, meta.place, moodLabel(meta)].filter(Boolean).join('  ·  '), L, metaY, 'left', 0.7, 20, CW);
    }
  },

  route(R) {
    const { g, T, page } = R;
    FILM.head(R, FILM.dayHead(R), 'ROUTE');
    const t = fit(R, 'head', page.title || tt('この日のルート'), { max: 56, min: 40, maxW: CW, maxLines: 2, track: 0.1, bal: true });
    g.fillStyle = T.ink;
    const last = drawLines(R, t, L, TOP + t.size * ASC, t.size * 1.35);
    // 下にその日の写真の小窓（白フチ）
    const ids = (page.mediaIds || []).slice(0, 3);
    const top = routeThumbs(R, ids, L, CW, BOT, GAP, (id, x, y, w, h) => FILM.frame(R, id, x, y, w, h, { caption: '' }));
    routeList(R, page.items || [], last + 90, {
      bottom: ids.length ? top - 70 : BOT,
      timeRole: 'label', timeSize: 22, titleSize: 32, placeSize: 20, dotX: L + 150, dotR: 8,
      line: rgba(T.ink, 0.35), lineW: 1.5, dot: (i, x, y) => {
        g.beginPath(); g.arc(x, y, 8, 0, Math.PI * 2);
        if (i === 0) { g.fillStyle = T.accent; g.fill(); } else { g.fillStyle = T.paper; g.fill(); g.strokeStyle = T.ink; g.lineWidth = 2; g.stroke(); }
      },
    });
  },

  summary(R) {
    const { g, T, page, trip } = R;
    FILM.head(R, 'THE END');
    const ids = (page.mediaIds || []).filter(Boolean).slice(0, 2);
    let y = TOP;
    if (ids.length) {
      const n = ids.length, w = n === 2 ? (CW - GAP) / 2 : CW;
      const [, oh] = FILM.outerFor(R, w - 2 * T.border, n === 2 ? 4 / 3 : 2.2);
      ids.forEach((id, k) => FILM.frame(R, id, L + k * (w + GAP), TOP, w, oh, { stamp: k === 0, no: FILM.no(R, k, n) }));
      y = TOP + oh + 40;
    }
    const st = statList(page.stats, trip);
    const days = page.stats?.days || tripDays(trip);
    const t = fit(R, 'head', page.title || (days ? tt('{n}日間の旅、おしまい。', { n: days }) : tt('旅のおわりに')), { max: 56, min: 40, maxW: CW, maxLines: 2, track: 0.1, bal: true });
    if (!ids.length) { // 写真なし: 見出しと数字のかたまりを天地中央に
      const bh = (t.lines.length - 1) * t.size * 1.35 + t.size + 70 + Math.ceil(st.length / 2) * 200;
      y = Math.max(TOP, (TOP + BOT) / 2 - bh / 2 - 40);
    }
    g.fillStyle = T.ink;
    const last = drawLines(R, t, L, y + (ids.length ? 40 : 0) + t.size * ASC, t.size * 1.35);
    statGrid(R, st, last + 70, ids.length ? BOT : last + 70 + Math.ceil(st.length / 2) * 200, {
      rule: rgba(T.ink, 0.2),
      draw: (s, i, x, yy, w, rh) => {
        FILM.label(R, s.label, x, yy + 44, 'left', 0.6, 20, w);
        const accent = i === 0 && !ids.length;
        g.fillStyle = accent ? T.accent : T.ink;
        valueText(R, s, x, yy + 44 + Math.min(110, rh - 50), w, 'head', 84, 30);
      },
    });
  },

  back(R) {
    const { g, T, page } = R;
    const id = page.mediaIds?.[0];
    if (id) {
      const [ow, oh] = FILM.outerFor(R, 420 - 2 * T.border, 1);
      FILM.frame(R, id, (PAGE_W - ow) / 2, 330, ow, oh, { stamp: true, no: 'FIN', caption: '' });
    } else hline(g, PAGE_W / 2 - 24, PAGE_W / 2 + 24, 1060, T.accent, 3);
    backText(R, id ? 960 : 900);
    setFont(R, 'head', 32); g.fillStyle = T.ink;
    text(g, 'TravelMemory', PAGE_W / 2, 1150, 32 * 0.12, 'center');
    FILM.label(R, backDate(R), PAGE_W / 2, BOT - 4, 'center', 0.55, 18);
  },
};

// ============================================================ マガジン
const MAG = {
  paper(R) { const { g, T } = R; g.fillStyle = T.paper; g.fillRect(0, 0, PAGE_W, PAGE_H); noiseFill(R, 0, 0, PAGE_W, PAGE_H, T.noise); },
  label(R, s, x, y, align = 'left', a = 0.62, size = 18, track = 0.2, maxW = 0) {
    const f = fitLine(R, 'label', size, s, maxW, track);
    R.g.fillStyle = rgba(R.T.ink, a); return text(R.g, f.s, x, y, f.size * track, align);
  },
  head(R, left) { if (left) MAG.label(R, left, L, HEAD_Y); },
  folio(R) {
    const { g, T } = R;
    setFont(R, 'head', 44); g.fillStyle = T.ink;
    const w = text(g, pad2(R.num), R_, FOLIO_Y + 6, 44 * 0.04, 'right');
    hline(g, R_ - w - 24 - 40, R_ - w - 24, FOLIO_Y - 9, rgba(T.ink, 0.8), 1);
  },
  /** 下マージン（ノンブルの左）に置く 1 行キャプション */
  stripCaption(R, s, x = L) {
    if (!s) return;
    const t = lines1(R, 'label', 20, s, R_ - 150 - x, 0.04);
    R.g.fillStyle = rgba(R.T.ink, 0.72);
    text(R.g, t.lines[0], x, FOLIO_Y, t.tr);
  },
  cap(R, id, x, y, w) {
    const s = captionOf(R, id); if (!s) return;
    const t = lines1(R, 'label', 20, s, w, 0.04);
    R.g.fillStyle = rgba(R.T.ink, 0.72); text(R.g, t.lines[0], x, y, t.tr);
  },
  firstCaption(R) { for (const id of R.page.mediaIds || []) { const c = captionOf(R, id); if (c) return c; } return ''; },
  dayHead(R) { return [R.page.dayIndex ? `DAY ${pad2(R.page.dayIndex)}` : '', dotDate(R.page.day)].filter(Boolean).join(' — '); },

  cover(R) {
    const { g, T, page, trip } = R;
    const id = page.mediaIds?.[0];
    const PH = 860;
    photo(R, id, 0, 0, PAGE_W, PH);
    const dest = page.subtitle || trip?.destination || '';
    // 縦書きの地名（右下）。高さに収まらなければ横組みにする
    const vTop = PH + 72, vH = BOT - vTop;
    const n = Array.from(dest).length;
    let vSize = n ? Math.min(84, Math.floor(vH / (n * 1.12))) : 0;
    const vertical = VERT && n && vSize >= 44; // 英語・韓国語は横組み（下の日付の行に入れる）
    let maxW = CW;
    if (vertical) {
      setFont(R, 'head', vSize); g.fillStyle = T.accent;
      vtext(g, dest, R_ - vSize / 2, vTop, vSize, vSize * 0.12);
      maxW = CW - vSize - 72;
    }
    const metaY = BOT - 4;
    const title = page.title || trip?.title || '';
    let t = fit(R, 'head', title, { max: 96, min: 60, maxW, maxLines: 2, track: 0.1, bal: true });
    if (t.lines.at(-1).endsWith('…')) t = fit(R, 'head', title, { max: 60, min: 48, maxW, maxLines: 3, track: 0.1, bal: true });
    const lh = t.size * 1.3;
    const ruleY = metaY - 52;
    const lastY = ruleY - 48;
    g.fillStyle = T.ink;
    drawLines(R, t, L, lastY - (t.lines.length - 1) * lh, lh);
    hline(g, L, L + 360, ruleY, T.ink, 1);
    MAG.label(R, [vertical ? '' : dest, rangeText(rangeOf(R))].filter(Boolean).join('  ·  '), L, metaY, 'left', 0.7, 20, 0.2, CW);
  },

  contents(R) {
    const { g, T, page, trip } = R;
    MAG.head(R, 'CONTENTS');
    const t = fit(R, 'head', page.title || trip?.title || '', { max: 56, min: 44, maxW: CW, maxLines: 2, track: 0.1, bal: true });
    g.fillStyle = T.ink;
    const y = drawLines(R, t, L, TOP + t.size * ASC, t.size * 1.35);
    setFont(R, 'label', 20); g.fillStyle = T.accent;
    text(g, contentsSub(page, trip), L, y + 60, 20 * 0.2);
    MAG.chapters(R, page.items || [], y + 120);
  },
  /** 目次の章: 大きな番号・地名・日付とページ・その章の写真の小窓。ページの下まで使う（章 6 つ以上は小窓を小さく、8 つ以上は外す） */
  chapters(R, items, y0, rule = rgba(R.T.ink, 0.5)) {
    const { g, T } = R;
    if (!items.length) return;
    const n = items.length, rowH = Math.min(250, (BOT - y0) / n);
    const thumb = n >= 8 ? 0 : Math.round(rowH - (n >= 6 ? 36 : 28));
    const numSize = clamp(Math.round(rowH * 0.42), 40, 96);
    items.forEach((it, i) => {
      const y = y0 + i * rowH;
      hline(g, L, R_, y, rule, 1);
      const mid = y + rowH / 2;
      setFont(R, 'head', numSize); g.fillStyle = T.ink;
      text(g, pad2(i + 1), L, mid + numSize * 0.34, 0);
      const tx = L + numSize * 1.5 + 24, tw2 = R_ - tx - (thumb ? thumb + 32 : 0);
      const t = lines1(R, 'head', rowH < 150 ? 28 : 34, it.place || it.title || '', tw2, 0.06);
      g.fillStyle = T.ink; text(g, t.lines[0], tx, mid - 4, t.tr);
      MAG.label(R, [it.place ? it.title : '', it.page ? `P.${pad2(it.page)}` : ''].filter(Boolean).join('  ·  '), tx, mid + 36, 'left', 0.62, 18, 0.12, tw2); // i18n-ok（飾りの英字）
      const id = thumb ? chapterPhoto(R.pages, it) : null;
      if (id) photo(R, id, R_ - thumb, mid - thumb / 2, thumb, thumb);
    });
    hline(g, L, R_, y0 + n * rowH, rule, 1);
  },

  day(R) {
    const { g, T, page } = R;
    const id = page.mediaIds?.[0];
    const title = dayTitle(page);
    const sub = page.subtitle && page.subtitle !== title ? page.subtitle : '';
    const colX = L + 270, numBase = 40 + 150 * 0.72; // 数字のベースライン（top からの距離）
    let t = null, s = null, colH = numBase;
    if (title) {
      t = fit(R, 'head', title, { max: 56, min: 38, maxW: R_ - colX, maxLines: 3, track: 0.08, bal: true });
      colH = 50 + t.size * (ASC + 0.3) + (t.lines.length - 1) * t.size * 1.45;
    }
    if (sub) { s = lines1(R, 'head', 26, sub, R_ - colX, 0.04, 2); colH += 60 + (s.lines.length - 1) * 26 * 1.8; }
    const blockH = Math.max(numBase, colH) + 24;
    let top;
    if (id) { // 写真は上と左右に裁ち落とし、文字のかたまりを下マージンに揃える
      top = BOT - blockH;
      photo(R, id, 0, 0, PAGE_W, top - 76);
    } else { MAG.head(R, MAG.dayHead(R)); top = Math.round((TOP + BOT) / 2 - blockH / 2); }
    setFont(R, 'label', 20); g.fillStyle = T.accent;
    text(g, 'DAY', L, top + 16, 20 * 0.3);
    setFont(R, 'head', 150); g.fillStyle = T.ink;
    text(g, pad2(page.dayIndex || 1), L - 6, top + numBase, 0);
    let last = top + numBase;
    if (title) {
      MAG.label(R, dotDate(page.day), colX, top + 16, 'left', 0.62, 20);
      g.fillStyle = T.ink; setFont(R, 'head', t.size);
      last = drawLines(R, t, colX, top + 50 + t.size * (ASC + 0.3), t.size * 1.45);
    } else { // 見出しなし: 日付を見出し代わりに（数字のベースラインに揃える）
      setFont(R, 'head', 44); g.fillStyle = T.ink;
      text(g, dotDate(page.day), colX, top + numBase, 44 * 0.1);
    }
    if (s) { g.fillStyle = rgba(T.ink, 0.75); setFont(R, 'head', 26); last = drawLines(R, s, colX, last + 60, 26 * 1.8); }
    vline(g, colX - 40, top - 4, Math.max(top + numBase, last) + 24, rgba(T.ink, 0.85), 1);
  },

  photo1(R) {
    const { g, T, page } = R;
    const id = page.mediaIds?.[0];
    if (page.variant === 'full') {
      photo(R, id, 0, 0, PAGE_W, BOT);
      MAG.stripCaption(R, captionOf(R, id));
      return;
    }
    MAG.head(R, MAG.dayHead(R));
    const vt = page.title || page.meta?.place || firstPlace(R.place) || '';
    const a = clamp(aspectOf(R, id), 0.66, 1.5);
    if (a > 1.05) {
      // 横長: 幅いっぱいに大きく（少しだけ切り抜く）、下に明朝の地名とキャプション
      const ph = Math.round(CW / Math.min(a, 1.15));
      photo(R, id, L, TOP, CW, ph);
      let y = TOP + ph + 70;
      if (vt) {
        const t = fit(R, 'head', vt, { max: 56, min: 34, maxW: CW, maxLines: 1, track: 0.08 });
        g.fillStyle = T.ink; drawLines(R, t, L, y + t.size * ASC, 0); y += t.size + 36;
      }
      hline(g, L, L + 60, y, T.accent, 1);
      MAG.cap(R, id, L, y + 44, CW);
      return;
    }
    if (vt && VERT && vertFits(vt, CH - 80)) {
      // 縦書きの地名は右上から、写真は左下へ（対角線の構図）
      const pw = 740;
      const ph = a >= 1 ? Math.round(pw / Math.min(a, 1.25)) : Math.min(pw / Math.max(a, 0.75), CH - 70);
      const py = BOT - 70 - ph;
      photo(R, id, L, py, pw, ph);
      MAG.cap(R, id, L, py + ph + 46, pw);
      const n = Array.from(vt).length;
      const size = clamp(Math.floor((CH - 40) / (n * 1.15)), 30, 56);
      setFont(R, 'head', size); g.fillStyle = T.ink;
      vtext(g, vt, R_ - size / 2 - 4, TOP, size, size * 0.15);
      // 縦書きの脇の細い罫
      vline(g, R_ - size - 36, TOP, TOP + 120, T.accent, 1);
    } else {
      // 横書きの言語: 地名は柱の右側に
      if (vt) MAG.label(R, vt, R_, HEAD_Y, 'right', 0.62, 18, 0.2, CW / 2 - 24);
      const [pw, ph] = fitBox(clamp(a, 0.75, 1.25), CW, CH - 90);
      const x = (PAGE_W - pw) / 2, y = TOP + (CH - 70 - ph) * 0.42;
      photo(R, id, x, y, pw, ph);
      MAG.cap(R, id, x, y + ph + 46, pw);
    }
  },
  photo2(R) {
    const ids = R.page.mediaIds || [];
    MAG.head(R, MAG.dayHead(R));
    if (R.page.variant === 'stagger') {
      photo(R, ids[0], L, TOP, 580, 820); MAG.cap(R, ids[0], L, TOP + 820 + 44, 580);
      const x = L + 580 + GAP, w = R_ - x, h = 660, y = BOT - 70 - h;
      photo(R, ids[1], x, y, w, h); MAG.cap(R, ids[1], x, y + h + 44, w);
    } else if (bothLandscape(R)) { // 横長 2 枚は上下に（キャプションは下マージンへ）
      const h = (CH - GAP) / 2;
      ids.slice(0, 2).forEach((id, k) => photo(R, id, L, TOP + k * (h + GAP), CW, h));
      MAG.stripCaption(R, MAG.firstCaption(R));
    } else {
      const w = (CW - GAP) / 2, h = 820, y = TOP + (CH - h - 70) * 0.42;
      ids.slice(0, 2).forEach((id, k) => { photo(R, id, L + k * (w + GAP), y, w, h); MAG.cap(R, id, L + k * (w + GAP), y + h + 44, w); });
    }
  },
  photo3(R) {
    const ids = R.page.mediaIds || [];
    if (R.page.variant === 'tallLeft') {
      const lw = 540;
      photo(R, ids[0], 0, 0, lw, PAGE_H);
      const x = lw + GAP, w = R_ - x, h = (CH - GAP) / 2;
      photo(R, ids[1], x, TOP, w, h); photo(R, ids[2], x, TOP + h + GAP, w, h);
      MAG.stripCaption(R, MAG.firstCaption(R), x);
    } else {
      const th = 640;
      photo(R, ids[0], 0, 0, PAGE_W, th);
      const w = (CW - GAP) / 2, y = th + GAP, h = BOT - y;
      photo(R, ids[1], L, y, w, h); photo(R, ids[2], L + w + GAP, y, w, h);
      MAG.stripCaption(R, MAG.firstCaption(R));
    }
  },
  photo4(R) {
    const ids = R.page.mediaIds || [];
    MAG.head(R, MAG.dayHead(R));
    gridRects().forEach((r, k) => photo(R, ids[k], ...r));
    MAG.stripCaption(R, MAG.firstCaption(R));
  },
  // モザイク: 細い線で区切った大 1 枚＋小。下に地名と番号付きキャプション
  photo5(R) { MAG.photoMany(R, 5); },
  photo6(R) { MAG.photoMany(R, 6); },
  photoMany(R, n) {
    const { g, T } = R, ids = R.page.mediaIds || [];
    MAG.head(R, MAG.dayHead(R));
    const foot = 96;
    mosaicRects(R, n, { x: L, y: TOP, w: CW, h: CH - foot }, 6, R.num % 2 === 0).forEach((r, k) => photo(R, ids[k], ...r));
    const place = firstPlace(R.place);
    let x = L;
    if (place) { const t = lines1(R, 'head', 38, place, CW * 0.45, 0.06); g.fillStyle = T.ink; x += text(g, t.lines[0], L, BOT - 12, t.tr) + 32; }
    const caps = numberedCaptions(R);
    if (caps) MAG.label(R, caps, R_, BOT - 14, 'right', 0.62, 18, 0.06, R_ - x);
  },
  // コンタクトシート: 見出し（地名）と 3×3 の正方形、「01 — 09・日付」
  photo9(R) {
    const { g, T } = R, ids = R.page.mediaIds || [];
    MAG.label(R, 'CONTACT SHEET', L, TOP + 18, 'left', 0.62, 18, 0.28); // i18n-ok（飾りの英字）
    const t = fit(R, 'head', firstPlace(R.place) || MAG.dayHead(R), { max: 52, min: 36, maxW: CW, maxLines: 1, track: 0.06 });
    g.fillStyle = T.ink; drawLines(R, t, L, TOP + 96, 0);
    const y = TOP + 150;
    contactRects({ x: L, y, w: CW, h: BOT - 70 - y }, 14).forEach((r, k) => photo(R, ids[k], ...r));
    MAG.label(R, [`01 — ${pad2(ids.length || 9)}`, dotDate(R.page.day)].filter(Boolean).join('  ·  '), L, BOT - 8, 'left', 0.62, 18, 0.16);
  },

  journal(R) {
    const { g, T, page } = R;
    const id = page.mediaIds?.[0], meta = page.meta || {};
    const lbl = ['JOURNAL', [page.day ? dotDate(page.day).slice(0, 5) : '', meta.time].filter(Boolean).join(' ')].filter(Boolean).join(' — ');
    const tail = [meta.place, moodLabel(meta)].filter(Boolean).join('  ·  ');
    if (id) {
      const PH = 560;
      photo(R, id, 0, 0, PAGE_W, PH);
      MAG.label(R, lbl, L, PH + 80, 'left', 0.62, 18, 0.2, CW);
      // ゴールドの引用符と、大きな明朝のひと言（短いほど大きく）
      setFont(R, 'head', 120); g.fillStyle = T.accent;
      text(g, '“', L - 8, PH + 210, 0);
      const top = PH + 200;
      const t = fitBody(R, page.text || '', CW, BOT - 120 - top, 64, 36, 1.7);
      g.fillStyle = T.ink;
      const last = drawLines(R, t, L, top + t.size * ASC, t.size * 1.7);
      hline(g, L, L + 120, last + 64, T.accent, 2);
      MAG.label(R, tail, L, last + 112, 'left', 0.62, 20, 0.12, CW);
    } else {
      MAG.head(R, MAG.dayHead(R));
      const vt = VERT && vertFits(meta.place || '', CH - 200) ? meta.place || '' : ''; // 横書きの言語・長すぎる地名は本文の下に
      let maxW = CW;
      if (vt) {
        const n = Array.from(vt).length, size = clamp(Math.floor((CH - 200) / (n * 1.15)), 30, 64);
        setFont(R, 'head', size); g.fillStyle = T.ink;
        vtext(g, vt, R_ - size / 2, TOP + 100, size, size * 0.15);
        maxW = CW - size - 100;
      }
      MAG.label(R, lbl, L, TOP + 120, 'left', 0.62, 18, 0.2, CW);
      const t = fitBody(R, page.text || '', maxW, BOT - 200 - (TOP + 200), 46, 38, 1.85);
      g.fillStyle = T.ink;
      const last = drawLines(R, t, L, TOP + 200 + t.size * ASC, t.size * 1.85);
      hline(g, L, L + 120, last + 64, T.accent, 2);
      const end = VERT ? moodLabel(meta) : tail;
      if (end) MAG.label(R, end, L, last + 112, 'left', 0.62, 20, 0.12, CW);
    }
  },

  // ルート: 大きな日の番号と見出し、点線でつないだ道のり、下にその日の写真の小窓
  route(R) {
    const { g, T, page } = R;
    MAG.head(R, MAG.dayHead(R));
    MAG.label(R, 'ROUTE', L, TOP + 16, 'left', 0.62, 18, 0.3); // i18n-ok（飾りの英字）
    // 日の番号は旅の日だけ（出発前・帰ったあとの章は見出しを左から）
    const num = page.dayIndex ? pad2(page.dayIndex) : '';
    if (num) { setFont(R, 'head', 150); g.fillStyle = T.ink; text(g, num, L - 6, TOP + 150, 0); }
    const colX = num ? L + 270 : L;
    const t = fit(R, 'head', page.title || tt('この日のルート'), { max: 52, min: 36, maxW: R_ - colX, maxLines: 2, track: 0.08, bal: true });
    g.fillStyle = T.ink;
    drawLines(R, t, colX, TOP + 150 - (t.lines.length - 1) * t.size * 1.35, t.size * 1.35);
    if (num) vline(g, colX - 40, TOP + 30, TOP + 160, rgba(T.ink, 0.85), 1);
    const ids = (page.mediaIds || []).slice(0, 3);
    const thumbsTop = routeThumbs(R, ids, L, CW, BOT - 60, 16);
    routePath(R, page.items || [], { x: L, y: TOP + 300, w: CW, h: (ids.length ? thumbsTop - 90 : BOT - 80) - (TOP + 300) });
  },
  summary(R) {
    const { g, T, page, trip } = R;
    MAG.head(R, 'SUMMARY');
    const st = statList(page.stats, trip);
    const t = fit(R, 'head', page.title || tt('旅のおわりに'), { max: 56, min: 40, maxW: CW, maxLines: 2, track: 0.1, bal: true });
    g.fillStyle = T.ink;
    const id = page.mediaIds?.[0];
    const rowH = st.length > 4 ? 128 : 150;
    const need = st.length * rowH;
    const tH = (t.lines.length - 1) * t.size * 1.35 + t.size;
    let y0 = TOP;
    if (!id) y0 = Math.max(TOP, Math.round((TOP + BOT) / 2 - (tH + 60 + need) / 2 - 30));
    let y = drawLines(R, t, L, y0 + t.size * ASC, t.size * 1.35) + 60;
    if (id && BOT - y - need > 300) {
      const ph = BOT - y - need - 40;
      photo(R, id, L, y, CW, ph);
      y += ph + 40;
    }
    st.forEach((s, i) => {
      const yy = y + i * rowH;
      hline(g, L, R_, yy, T.ink, 1);
      MAG.label(R, s.label, L, yy + rowH / 2 + 8, 'left', 0.62, 20, 0.2, 360);
      g.fillStyle = i === 0 ? T.accent : T.ink;
      valueText(R, s, R_, yy + rowH / 2 + 30, CW - 400, 'head', 80, 28, 'right');
    });
    if (st.length) hline(g, L, R_, y + st.length * rowH, T.ink, 1);
  },

  back(R) {
    const { g, T, page } = R;
    const id = page.mediaIds?.[0];
    // 最後の 1 枚と、日付・日数・場所の数（締めのことばは入れない。ひと言は編集で入れたときだけ）
    if (id) { const [w, h] = fitBox(clamp(aspectOf(R, id), 0.75, 1.33), 500, 560); photo(R, id, (PAGE_W - w) / 2, 250 + (560 - h) / 2, w, h); }
    // 写真が無い（既存のアルバムなど）ときは、文字のかたまりを天地の中ほどへ
    const note = (page.text || '').trim();
    const y = id ? 910 : 600;
    MAG.label(R, 'THE END', PAGE_W / 2, y, 'center', 0.7, 20, 0.36); // i18n-ok（飾りの英字）
    hline(g, PAGE_W / 2 - 20, PAGE_W / 2 + 20, y + 30, T.accent, 1);
    if (note) backText(R, y + 100);
    MAG.label(R, [backDate(R), tripStats(R)].filter(Boolean).join('  ·  '), PAGE_W / 2, note ? y + 200 : y + 110, 'center', 0.62, 18, 0.14, CW);
    MAG.label(R, 'TRAVEL MEMORY', PAGE_W / 2, BOT - 4, 'center', 0.5, 16, 0.4); // i18n-ok（飾りの英字）
  },
};

// ============================================================ ポップ
const POP = {
  paper(R) { const { g, T } = R; g.fillStyle = T.paper; g.fillRect(0, 0, PAGE_W, PAGE_H); },
  circle(R, cx, cy, r) { const g = R.g; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fillStyle = R.accent; g.fill(); },
  /** ラベルの丸ピル（太陽色はページに 1 つだけ） */
  pill(R, s, x, y, maxW = CW) {
    const { g, T } = R;
    if (!s) return 0;
    const f = fitLine(R, 'head', 24, s, maxW - 56, 0.08);
    s = f.s;
    const tr = f.size * 0.08, w = tw(g, s, tr) + 56, h = 56;
    rrect(g, x + 1.5, y + 1.5, w - 3, h - 3, h / 2);
    g.fillStyle = T.sun; g.fill();
    g.strokeStyle = T.ink; g.lineWidth = 3; g.stroke();
    g.fillStyle = T.ink; text(g, s, x + 28, y + 37, tr);
    return w;
  },
  photo(R, id, x, y, w, h) {
    const { g, T } = R;
    photo(R, id, x, y, w, h, T.radius);
    rrect(g, x + T.outline / 2, y + T.outline / 2, w - T.outline, h - T.outline, T.radius - T.outline / 2);
    g.strokeStyle = T.ink; g.lineWidth = T.outline; g.stroke();
  },
  body(R, size) { setFont(R, 'label', size); },
  small(R, s, x, y, align = 'left', a = 0.72, size = 24, track = 0.04, maxW = 0) {
    const f = fitLine(R, 'label', size, s, maxW, track);
    R.g.fillStyle = rgba(R.T.ink, a); return text(R.g, f.s, x, y, f.size * track, align);
  },
  folio(R) {
    setFont(R, 'head', 20); R.g.fillStyle = rgba(R.T.ink, 0.7);
    text(R.g, pad2(R.num), PAGE_W / 2, FOLIO_Y, 20 * 0.1, 'center');
  },
  dayPill(R) {
    const p = R.page; if (!p.dayIndex && !p.day) return '';
    const d = parseYmd(p.day);
    return [p.dayIndex ? tt('{n}日目', { n: p.dayIndex }) : '', d ? fmtDate(d, 'md') : ''].filter(Boolean).join(' ');
  },
  /** 写真ページ共通: ピル + 写真エリア + 下のキャプション行 */
  photoArea(R, cx, cy, cr, capBelow = false) {
    POP.circle(R, cx, cy, cr);
    const pill = POP.dayPill(R);
    if (pill) POP.pill(R, pill, L, TOP);
    const caps = [...new Set((R.page.mediaIds || []).map((id) => captionOf(R, id)).filter(Boolean))];
    const y0 = pill ? TOP + 56 + 28 : TOP;
    const y1 = caps.length ? BOT - 62 : BOT;
    if (caps.length && !capBelow) {
      const t = lines1(R, 'head', 24, caps.join('  /  '), CW, 0.04);
      R.g.fillStyle = R.T.ink; text(R.g, t.lines[0], L, BOT - 8, t.tr);
    }
    return [y0, y1];
  },

  cover(R) {
    const { g, T, page, trip } = R;
    POP.circle(R, 1010, 60, 300);
    POP.pill(R, 'TRIP BOOK', L, TOP);
    const t = fit(R, 'head', page.title || trip?.title || '', { max: 96, min: 60, maxW: CW, maxLines: 2, track: 0.06, bal: true });
    const lh = t.size * 1.25, metaY = BOT - 4, lastY = metaY - 66;
    const firstY = lastY - (t.lines.length - 1) * lh;
    const y0 = TOP + 56 + 32, y1 = firstY - t.size * ASC - 48;
    POP.photo(R, page.mediaIds?.[0], L, y0, CW, y1 - y0);
    g.fillStyle = T.ink; setFont(R, 'head', t.size);
    drawLines(R, t, L, firstY, lh);
    const days = tripDays(rangeOf(R));
    POP.small(R, [page.subtitle || trip?.destination, rangeText(rangeOf(R)), days ? tt('{n}日間', { n: days }) : ''].filter(Boolean).join(DOT), L + 4, metaY, 'left', 0.75, 26, 0.04, CW - 4);
  },

  contents(R) {
    const { g, T, page, trip } = R;
    POP.circle(R, 60, 1300, 260);
    POP.pill(R, tt('もくじ'), L, TOP);
    const t = fit(R, 'head', page.title || trip?.title || '', { max: 56, min: 44, maxW: CW, maxLines: 2, track: 0.06, bal: true });
    g.fillStyle = T.ink;
    const y = drawLines(R, t, L, TOP + 84 + t.size * ASC + 20, t.size * 1.3);
    POP.small(R, contentsSub(page, trip), L, y + 56, 'left', 0.75, 24, 0.12);
    listRows(R, page.items || [], y + 110, {
      num: (i, x, yy) => {
        g.beginPath(); g.arc(x + 32, yy - 14, 32, 0, Math.PI * 2);
        g.fillStyle = T.paper; g.fill(); g.strokeStyle = T.ink; g.lineWidth = 3; g.stroke();
        setFont(R, 'head', 26); g.fillStyle = T.ink; text(g, String(i + 1), x + 32, yy - 4, 0, 'center');
        return null;
      },
      rule: null, numX: L, textX: L + 100, pop: true,
    });
  },

  day(R) {
    const { g, T, page } = R;
    POP.circle(R, 1060, 70, 250); // 見出しが下に来るので円は右上
    POP.pill(R, page.dayIndex ? `DAY ${page.dayIndex}` : 'DAY', L, TOP);
    const id = page.mediaIds?.[0];
    const title = dayTitle(page);
    const sub = page.subtitle && page.subtitle !== title ? page.subtitle : '';
    // 見出しがなければ日付（12月16日（水））を見出しにする。ピルの DAY n とは重ねない
    const t = fit(R, 'head', title || longDate(page.day), { max: 56, min: 40, maxW: CW, maxLines: 3, track: 0.06, bal: true });
    const s = sub ? lines1(R, 'label', 26, sub, CW, 0.04, 2) : null;
    let blockH = t.size * ASC + (t.lines.length - 1) * t.size * 1.3 + (title ? 56 : 0) + (s ? 54 + (s.lines.length - 1) * 26 * 1.8 : 0);
    const y0 = TOP + 56 + 32;
    let y;
    if (id) { y = BOT - 6 - blockH; POP.photo(R, id, L, y0, CW, y - 60 - y0); } else y = Math.round((TOP + BOT) / 2 - blockH / 2);
    g.fillStyle = T.ink; setFont(R, 'head', t.size);
    let last = drawLines(R, t, L, y + t.size * ASC, t.size * 1.3);
    if (title) { POP.small(R, dotDate(page.day), L, last + 56, 'left', 0.75, 26, 0.12); last += 56; }
    if (s) { g.fillStyle = rgba(T.ink, 0.8); setFont(R, 'label', 26); drawLines(R, s, L, last + 54, 26 * 1.8); }
  },

  photo1(R) {
    const id = R.page.mediaIds?.[0];
    const full = R.page.variant === 'full';
    const [y0, y1] = full ? POP.photoArea(R, 1080, 660, 200) : POP.photoArea(R, 1060, 140, 260, true);
    if (full) { POP.photo(R, id, L, y0, CW, y1 - y0 - GAP); return; }
    const a = clamp(aspectOf(R, id), 0.8, 1.2);
    const [w, h] = fitBox(a, CW, BOT - y0 - 80);
    const x = (PAGE_W - w) / 2, y = y0 + (BOT - y0 - 70 - h) * 0.42;
    POP.photo(R, id, x, y, w, h);
    const cap = captionOf(R, id);
    if (cap) { const t = lines1(R, 'head', 24, cap, w, 0.04); R.g.fillStyle = R.T.ink; text(R.g, t.lines[0], x, y + h + 52, t.tr); }
  },
  photo2(R) {
    const ids = R.page.mediaIds || [];
    const st = R.page.variant === 'stagger';
    const [y0, y1] = st ? POP.photoArea(R, 1080, 700, 230) : POP.photoArea(R, 0, 660, 200);
    const H = y1 - y0 - GAP;
    if (st) {
      const w = 620, h = (H - GAP) / 2;
      POP.photo(R, ids[0], L, y0, w, h); POP.photo(R, ids[1], R_ - w, y0 + h + GAP, w, h);
    } else if (bothLandscape(R)) {
      const h = (H - GAP) / 2;
      POP.photo(R, ids[0], L, y0, CW, h); POP.photo(R, ids[1], L, y0 + h + GAP, CW, h);
    } else {
      const w = (CW - GAP) / 2, h = Math.min(H, 820), y = y0 + (H - h) * 0.42;
      POP.photo(R, ids[0], L, y, w, h); POP.photo(R, ids[1], L + w + GAP, y, w, h);
    }
  },
  photo3(R) {
    const ids = R.page.mediaIds || [];
    const tall = R.page.variant === 'tallLeft';
    const [y0, y1] = tall ? POP.photoArea(R, 1070, 90, 230) : POP.photoArea(R, 1060, 640, 210);
    const H = y1 - y0 - GAP, w = (CW - GAP) / 2;
    if (tall) {
      const h = (H - GAP) / 2;
      POP.photo(R, ids[0], L, y0, w, H); POP.photo(R, ids[1], L + w + GAP, y0, w, h); POP.photo(R, ids[2], L + w + GAP, y0 + h + GAP, w, h);
    } else {
      const th = Math.round((H - GAP) * 0.58), bh = H - GAP - th;
      POP.photo(R, ids[0], L, y0, CW, th); POP.photo(R, ids[1], L, y0 + th + GAP, w, bh); POP.photo(R, ids[2], L + w + GAP, y0 + th + GAP, w, bh);
    }
  },
  photo4(R) {
    const ids = R.page.mediaIds || [];
    const [y0, y1] = POP.photoArea(R, 1050, 110, 220);
    const H = y1 - y0 - GAP, w = (CW - GAP) / 2, h = (H - GAP) / 2;
    [0, 1, 2, 3].forEach((k) => POP.photo(R, ids[k], L + (k % 2) * (w + GAP), y0 + Math.floor(k / 2) * (h + GAP), w, h));
  },
  // 写真の多いページ: 丸いフチの写真を並べる
  photo5(R) { POP.photoMany(R, 5); },
  photo6(R) { POP.photoMany(R, 6); },
  photoMany(R, n) {
    const ids = R.page.mediaIds || [];
    const [y0, y1] = POP.photoArea(R, 1050, 110, 220);
    mosaicRects(R, n, { x: L, y: y0, w: CW, h: y1 - y0 - GAP }, GAP, R.num % 2 === 0).forEach((r, k) => POP.photo(R, ids[k], ...r));
  },
  photo9(R) {
    const ids = R.page.mediaIds || [];
    const [y0, y1] = POP.photoArea(R, 1050, 110, 220);
    contactRects({ x: L, y: y0, w: CW, h: y1 - y0 - GAP }, GAP).forEach((r, k) => POP.photo(R, ids[k], ...r));
  },

  journal(R) {
    const { g, T, page } = R;
    const id = page.mediaIds?.[0], meta = page.meta || {};
    POP.circle(R, id ? 1060 : 1070, id ? 110 : 1300, id ? 210 : 260);
    const ml = moodLabel(meta);
    POP.pill(R, ml || tt('きろく'), L, TOP);
    let top = TOP + 56 + 40;
    if (id) { POP.photo(R, id, L, top, CW, 560); top += 560 + 70; } else top = 400;
    const metaY = BOT - 4;
    const t = fitBody(R, page.text || '', CW, metaY - 80 - top, 56, 36, 1.75, 'label');
    g.fillStyle = T.ink;
    drawLines(R, t, L, top + t.size * ASC, t.size * 1.75);
    POP.small(R, [meta.time, meta.place].filter(Boolean).join(DOT), L, metaY, 'left', 0.75, 24, 0.08, CW);
  },

  route(R) {
    const { g, T, page } = R;
    POP.circle(R, -20, 1370, 230);
    POP.pill(R, page.dayIndex ? `DAY ${page.dayIndex}` : 'ROUTE', L, TOP);
    const t = fit(R, 'head', page.title || tt('この日のルート'), { max: 56, min: 40, maxW: CW, maxLines: 2, track: 0.06, bal: true });
    g.fillStyle = T.ink;
    const last = drawLines(R, t, L, TOP + 84 + 24 + t.size * ASC, t.size * 1.3);
    // 下にその日の写真の小窓（丸いフチ）
    const ids = (page.mediaIds || []).slice(0, 3);
    const top = routeThumbs(R, ids, L, CW, BOT, GAP, (id, x, y, w, h) => POP.photo(R, id, x, y, w, h));
    routeList(R, page.items || [], last + 100, {
      bottom: ids.length ? top - 70 : BOT,
      timeRole: 'head', timeSize: 24, titleSize: 30, titleRole: 'head', placeSize: 22, placeRole: 'label', dotX: L + 150, dotR: 12,
      line: T.ink, lineW: 4, dot: (i, x, y) => {
        g.beginPath(); g.arc(x, y, 12, 0, Math.PI * 2);
        g.fillStyle = i === 0 ? T.ink : T.paper; g.fill(); g.strokeStyle = T.ink; g.lineWidth = 4; g.stroke();
      },
    });
  },

  summary(R) {
    const { g, T, page, trip } = R;
    POP.circle(R, 1020, 130, 230);
    POP.pill(R, tt('旅のまとめ'), L, TOP);
    const t = fit(R, 'head', page.title || tt('おつかれさま！'), { max: 72, min: 48, maxW: CW, maxLines: 2, track: 0.06, bal: true });
    const st = statList(page.stats, trip);
    const cols = 2, w = (CW - GAP) / cols, rows = Math.ceil(st.length / cols);
    const tH = (t.lines.length - 1) * t.size * 1.25 + t.size;
    let ty = TOP + 84 + 30;
    const id = page.mediaIds?.[0];
    if (!id) { // 写真なし: 見出し＋カードを天地中央へ
      const bh = tH + 70 + rows * 250 + (rows - 1) * GAP;
      ty = Math.max(ty, Math.round((ty + BOT) / 2 - bh / 2));
    }
    g.fillStyle = T.ink;
    const last = drawLines(R, t, L, ty + t.size * ASC, t.size * 1.25);
    const y0 = last + 70;
    const ch = rows ? Math.min(250, (BOT - y0 - (rows - 1) * GAP) / rows) : 0;
    st.forEach((s, i) => {
      const x = L + (i % cols) * (w + GAP), y = y0 + Math.floor(i / cols) * (ch + GAP);
      rrect(g, x + 1.5, y + 1.5, w - 3, ch - 3, 36);
      g.fillStyle = T.paper; g.fill(); g.strokeStyle = T.ink; g.lineWidth = 3; g.stroke();
      POP.small(R, s.label, x + 36, y + 58, 'left', 0.75, 24, 0.06, w - 72);
      g.fillStyle = T.ink;
      valueText(R, s, x + 36, y + ch - 44, w - 72, 'head', 84, 30);
    });
    const yEnd = y0 + rows * (ch + GAP);
    if (id && BOT - yEnd > 220) POP.photo(R, id, L, yEnd, CW, BOT - yEnd);
  },

  back(R) {
    const { g, T, page } = R;
    const id = page.mediaIds?.[0];
    if (id) { POP.circle(R, 700, 380, 200); POP.photo(R, id, (PAGE_W - 440) / 2, 360, 440, 440); } else POP.circle(R, PAGE_W / 2, 640, 220);
    backText(R, 930);
    setFont(R, 'head', 48); g.fillStyle = T.ink;
    text(g, 'TravelMemory', PAGE_W / 2, 1080, 48 * 0.06, 'center');
    POP.small(R, backDate(R), PAGE_W / 2, 1140, 'center', 0.7, 22, 0.1);
  },
};

// ============================================================ クラシック
// 白い紙・大きな写真・細い 1 本線の枠で囲んだ大文字ラベル（例: EUROPE / BERLIN）。
// 写真の外周の余白（M）と写真どうしのすき間（G）は全ページ同じ。文字ページの本文は共通の版面（L〜R_）に置く。
const CM = 48, CG = 16, CIW = PAGE_W - CM * 2, CIH = PAGE_H - CM * 2, CBOT = PAGE_H - CM;
const C_BAND = 150; // 写真ページの上のラベル帯の高さ
/** 欧文（ラテン文字・記号）だけか。欧文は大文字にして横に縮め、字間を広げる。和文・ハングルはそのまま */
const latinish = (s) => /^[\u0000-ɏ -⁯]*$/.test(s);
/** 地名の並び（「A・B・C」）から最初の 1 つ */
const firstPlace = (s) => String(s || '').split(/[・、，,／/]/)[0].trim();
/** 横方向に縮めて描く（sx = 1 なら普通の text と同じ）。描いた幅を返す */
function ctext(g, s, x, y, tr, sx, align = 'left') {
  const w = tw(g, s, tr / sx) * sx;
  const x0 = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
  g.save(); g.translate(x0, y); g.scale(sx, 1); text(g, s, 0, 0, tr / sx); g.restore();
  return w;
}
function subFont(R, size) { R.g.font = `italic 400 ${size}px Georgia, "Times New Roman", "Noto Serif", serif`; }
/** 写真の一部分の平均輝度 0..1（描いた後のキャンバスから測る。測れなければ 0.5） */
function regionLuma(R, x, y, w, h) {
  try {
    const s = R.scale;
    const W = Math.max(1, Math.round(w * s)), H = Math.max(1, Math.round(h * s));
    const d = R.g.getImageData(Math.round(x * s), Math.round(y * s), W, H).data;
    const step = Math.max(1, Math.floor((W * H) / 4000)) * 4;
    let sum = 0, n = 0;
    for (let i = 0; i < d.length; i += step) { sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; n++; }
    return n ? sum / (n * 255) : 0.5;
  } catch { return 0.5; }
}

/**
 * 枠付きラベルの寸法を測る（描かない）。幅に入らなければ min まで縮め、それでも入らなければ末尾を「…」に。
 * padX / padY / padB は文字サイズに対する比率（padB = 下の余白。省略時 padY）
 */
function measureLabel(R, s, { size, min = Math.round(size * 0.55), maxW, padX = 0.34, padY = 0.3, padB = null }) {
  const g = R.g;
  s = String(s ?? '').trim().toUpperCase();
  if (!s) return null;
  const lat = latinish(s);
  const sx = lat ? R.T.condense : 1, trEm = lat ? 0.16 : 0.1;
  const boxW = (str, sz) => tw(g, str, (sz * trEm) / sx) * sx + 2 * padX * sz;
  let sz = size;
  setFont(R, 'head', sz);
  while (sz > min && boxW(s, sz) > maxW) { sz -= 2; setFont(R, 'head', sz); }
  if (boxW(s, sz) > maxW) {
    const a = Array.from(s);
    while (a.length > 1 && boxW(a.join('') + '…', sz) > maxW) a.pop();
    s = a.join('').trimEnd() + '…';
  }
  const m = g.measureText(s);
  // 字面の高さ（大文字・漢字のどちらでも枠の中で上下が釣り合うように実測。測れない環境では概算）
  const asc = Math.max(m.actualBoundingBoxAscent || 0, sz * (lat ? 0.7 : 0.8));
  const desc = Math.max(0, Math.min(m.actualBoundingBoxDescent || 0, sz * 0.25));
  const pt = padY * sz, pb = (padB ?? padY) * sz;
  return { s, size: sz, sx, tr: sz * trEm, w: boxW(s, sz), h: pt + asc + desc + pb, pt, asc };
}
/**
 * 測ったラベルを (x, y = 枠の上端) に描く。sub を渡すと、下の枠線の中央を切って筆記体風の小さな文字を載せる。
 * 戻り値: 枠の矩形 { x, y, w, h }
 */
function drawLabel(R, lab, x, y, { align = 'left', color = R.T.ink, lw = R.T.line, sub = '', subSize = 0 } = {}) {
  if (!lab) return null;
  const g = R.g;
  const bx = align === 'center' ? x - lab.w / 2 : align === 'right' ? x - lab.w : x;
  const cx = bx + lab.w / 2, x1 = bx + lw / 2, x2 = bx + lab.w - lw / 2, y1 = y + lw / 2, y2 = y + lab.h - lw / 2;
  g.strokeStyle = color; g.lineWidth = lw; g.lineCap = 'butt';
  g.beginPath();
  if (sub && subSize) {
    subFont(R, subSize);
    const half = Math.min(tw(g, sub, subSize * 0.04) / 2 + subSize * 0.45, lab.w / 2 - lw * 4);
    g.moveTo(cx - half, y2); g.lineTo(x1, y2); g.lineTo(x1, y1); g.lineTo(x2, y1); g.lineTo(x2, y2); g.lineTo(cx + half, y2);
  } else {
    g.rect(x1, y1, x2 - x1, y2 - y1);
  }
  g.stroke();
  setFont(R, 'head', lab.size); g.fillStyle = color;
  ctext(g, lab.s, cx, y + lab.pt + lab.asc, lab.tr, lab.sx, 'center');
  if (sub && subSize) {
    subFont(R, subSize); g.fillStyle = color;
    text(g, sub, cx, y2 + subSize * 0.24, subSize * 0.04, 'center');
  }
  return { x: bx, y, w: lab.w, h: lab.h };
}

const CLASSIC = {
  paper(R) { const { g, T } = R; g.fillStyle = T.paper; g.fillRect(0, 0, PAGE_W, PAGE_H); },
  /** 字間を広げた小さな文字（日付・キャプションなど） */
  small(R, s, x, y, align = 'left', a = 0.6, size = 18, maxW = 0, color = R.T.ink) {
    if (!s) return 0;
    const f = fitLine(R, 'label', size, s, maxW, 0.2);
    R.g.fillStyle = rgba(color, a); return text(R.g, f.s, x, y, f.size * 0.2, align);
  },
  folio(R) {
    const p = R.page;
    if (p.type === 'photo1' && p.variant === 'full') return; // 全面写真の上には載せない
    CLASSIC.small(R, pad2(R.num), PAGE_W / 2, PAGE_H - 16, 'center', 0.45, 15);
  },
  dayHead(R) { return [R.page.dayIndex ? `DAY ${R.page.dayIndex}` : '', dotDate(R.page.day)].filter(Boolean).join('  ·  '); },
  /** 写真ページのラベル（その章の地名の最初の 1 つ / DAY n） */
  photoLabel(R) { return firstPlace(R.place) || (R.page.dayIndex ? `DAY ${R.page.dayIndex}` : ''); },
  /**
   * ラベル帯: 低い帯（< 260）は左にラベル・右に日付、高い帯はラベルと日付を中央に縦に積む。
   * center = true なら低い帯でもラベルを中央に置き、日付は出さない（細い列用）
   */
  band(R, s, x, y, w, h, { center = false } = {}) {
    const day = CLASSIC.dayHead(R);
    if (h >= 260) {
      const lab = measureLabel(R, s, { size: 72, maxW: w - 40 });
      const total = lab.h + (day ? 54 : 0);
      const top = y + (h - total) / 2;
      drawLabel(R, lab, x + w / 2, top, { align: 'center' });
      if (day) CLASSIC.small(R, day, x + w / 2, top + lab.h + 48, 'center', 0.55, 18, w - 40);
      return;
    }
    if (center) {
      const lab = measureLabel(R, s, { size: 60, maxW: w - 24 });
      drawLabel(R, lab, x + w / 2, y + (h - lab.h) / 2, { align: 'center' });
      return;
    }
    setFont(R, 'label', 18);
    const dayW = day ? Math.min(tw(R.g, day, 18 * 0.2), w * 0.4) : 0;
    const lab = measureLabel(R, s, { size: 60, maxW: w - (dayW ? dayW + 48 : 0) });
    const top = y + (h - lab.h) / 2;
    drawLabel(R, lab, x, top);
    if (day) CLASSIC.small(R, day, x + w, top + lab.h / 2 + 7, 'right', 0.55, 18, w * 0.4);
  },
  /** 2 枚を同じ高さで横に並べる（幅は縦横比に比例）。行の高さを返す */
  row(R, ids, x, yBottom, w, maxH) {
    const as = ids.map((id) => clamp(aspectOf(R, id), 0.6, 1.8));
    const h = Math.min(maxH, (w - CG * (ids.length - 1)) / as.reduce((a, b) => a + b, 0));
    const ws = as.map((a) => a * h);
    let cx = x + (w - ws.reduce((a, b) => a + b, 0) - CG * (ids.length - 1)) / 2;
    ids.forEach((id, k) => { photo(R, id, cx, yBottom - h, ws[k], h); cx += ws[k] + CG; });
    return h;
  },

  cover(R) {
    const { g, T, page, trip } = R;
    const id = page.mediaIds?.[0];
    const head = page.subtitle || trip?.destination || page.title || trip?.title || '';
    const name = page.title || trip?.title || '';
    const lab = measureLabel(R, head, { size: 140, min: 56, maxW: PAGE_W - 240, padX: 0.42, padY: 0.34, padB: 0.5 });
    const subSize = lab ? Math.round(clamp(lab.size * 0.4, 30, 52)) : 0;
    let color = T.ink, top;
    if (id) {
      photo(R, id, 0, 0, PAGE_W, PAGE_H);
      top = Math.round(PAGE_H * 0.15);
      if (lab) {
        // 枠のあたりが明るければ墨、暗ければ白。読みやすいよう、ごく薄いぼかしを敷く
        const lum = regionLuma(R, PAGE_W / 2 - lab.w / 2, top, lab.w, lab.h);
        const dark = lum > 0.58;
        color = dark ? T.ink : T.white;
        const cx = PAGE_W / 2, cy = top + lab.h / 2, r = lab.w * 0.8;
        const grad = g.createRadialGradient(cx, cy, 0, cx, cy, r);
        grad.addColorStop(0, dark ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.24)');
        grad.addColorStop(1, dark ? 'rgba(255,255,255,0)' : 'rgba(0,0,0,0)');
        g.fillStyle = grad; g.fillRect(cx - r, cy - r, r * 2, r * 2);
      }
      // 下に旅の名前と日付（写真の下側を少し暗くして白で）
      const grad = g.createLinearGradient(0, PAGE_H - 320, 0, PAGE_H);
      grad.addColorStop(0, 'rgba(0,0,0,0)'); grad.addColorStop(1, 'rgba(0,0,0,0.42)');
      g.fillStyle = grad; g.fillRect(0, PAGE_H - 320, PAGE_W, 320);
    } else {
      top = Math.round(PAGE_H * 0.36 - (lab ? lab.h / 2 : 0));
    }
    if (lab) drawLabel(R, lab, PAGE_W / 2, top, { align: 'center', color, sub: 'trip', subSize }); // i18n-ok（飾りの英字）
    const foot = id ? T.white : T.ink;
    const range = rangeText(rangeOf(R));
    if (name && name !== head) CLASSIC.small(R, name, PAGE_W / 2, PAGE_H - 112, 'center', 0.95, 28, PAGE_W - 200, foot);
    if (range) CLASSIC.small(R, range, PAGE_W / 2, PAGE_H - 66, 'center', 0.8, 20, PAGE_W - 200, foot);
  },

  contents(R) {
    const { g, T, page, trip } = R;
    const lab = measureLabel(R, 'CONTENTS', { size: 40, maxW: CW });
    drawLabel(R, lab, L, TOP);
    const t = fit(R, 'head', page.title || trip?.title || '', { max: 52, min: 38, maxW: CW, maxLines: 2, track: 0.04, bal: true });
    g.fillStyle = T.ink;
    const last = drawLines(R, t, L, TOP + lab.h + 76 + t.size * ASC, t.size * 1.35);
    CLASSIC.small(R, contentsSub(page, trip), L, last + 52, 'left', 0.6, 18, CW);
    MAG.chapters(R, page.items || [], last + 110, rgba(T.ink, 0.2)); // 章ごとの番号・地名・ページ・写真の小窓
  },

  day(R) {
    const { g, T, page } = R;
    const id = page.mediaIds?.[0];
    const title = dayTitle(page);
    const labelText = title || (page.dayIndex ? `DAY ${page.dayIndex}` : page.title || page.meta?.label || '');
    const dayTxt = title ? CLASSIC.dayHead(R) : dotDate(page.day);
    const sub = page.subtitle && page.subtitle !== title ? page.subtitle : '';
    const lab = measureLabel(R, labelText, { size: 88, min: 44, maxW: CIW - 40, padX: 0.36, padY: 0.3 });
    if (id) {
      const top = 92;
      const lh = lab ? lab.h : 0;
      if (lab) drawLabel(R, lab, PAGE_W / 2, top, { align: 'center' });
      let y = top + lh;
      if (dayTxt) { CLASSIC.small(R, dayTxt, PAGE_W / 2, y + 50, 'center', 0.6, 20, CIW); y += 50; }
      y += 44;
      photo(R, id, CM, y, CIW, CBOT - y);
      return;
    }
    // 写真なし: ラベル・日付・サブタイトルのかたまりを天地中央に
    const s = sub ? lines1(R, 'label', 26, sub, CW, 0.04, 2) : null;
    const total = (lab ? lab.h : 0) + (dayTxt ? 60 : 0) + (s ? 70 + (s.lines.length - 1) * 26 * 1.8 : 0);
    let y = Math.round((PAGE_H - total) / 2 - 30);
    if (lab) { drawLabel(R, lab, PAGE_W / 2, y, { align: 'center' }); y += lab.h; }
    if (dayTxt) { y += 60; CLASSIC.small(R, dayTxt, PAGE_W / 2, y, 'center', 0.6, 20, CW); }
    if (s) { setFont(R, 'label', 26); g.fillStyle = rgba(T.ink, 0.75); drawLines(R, s, PAGE_W / 2, y + 70, 26 * 1.8, 'center'); }
  },

  photo1(R) {
    const { page } = R;
    const id = page.mediaIds?.[0];
    if (page.variant === 'full') { photo(R, id, 0, 0, PAGE_W, PAGE_H); return; }
    // 写真はページいっぱいに（縦横比は少しだけ切り抜いて合わせる）。余白は地名と日付だけに使う
    const { g, T } = R;
    const a = clamp(aspectOf(R, id), 0.66, 1.5);
    const vt = page.title || page.meta?.place || firstPlace(R.place) || '';
    const foot = [CLASSIC.dayHead(R), captionOf(R, id)].filter(Boolean).join('  ·  ');
    if (a > 1.05) {
      // 横長: 上に幅いっぱい、下の帯に枠付きの地名と日付
      const h = Math.round(CIW / Math.min(a, 1.15));
      photo(R, id, CM, CM, CIW, h);
      const y = CM + h + CG, bh = CBOT - y;
      const lab = vt ? measureLabel(R, vt, { size: 52, min: 30, maxW: CIW - 80 }) : null;
      const total = (lab ? lab.h : 0) + (foot ? 56 : 0);
      const top = y + (bh - total) / 2;
      if (lab) drawLabel(R, lab, PAGE_W / 2, top, { align: 'center' });
      CLASSIC.small(R, foot, PAGE_W / 2, top + (lab ? lab.h : 0) + 50, 'center', 0.6, 18, CIW - 80);
      return;
    }
    if (vt && VERT && vertFits(vt, CH - 80)) {
      // 縦長: 左に高さいっぱい、右の余白に縦書きの地名
      const n = Array.from(vt).length, size = clamp(Math.floor((CH - 80) / (n * 1.15)), 30, 56);
      const pw = R_ - L - size - 90, ph = CH - 110;
      photo(R, id, L, TOP, pw, ph);
      setFont(R, 'head', size); g.fillStyle = T.ink;
      vtext(g, vt, R_ - size / 2, TOP, size, size * 0.15);
      vline(g, R_ - size - 34, TOP, TOP + 120, rgba(T.ink, 0.6), 1);
      hline(g, L, L + 60, TOP + ph + 44, rgba(T.ink, 0.6), 1);
      CLASSIC.small(R, foot, L, TOP + ph + 86, 'left', 0.6, 18, pw);
      return;
    }
    let top = TOP;
    if (vt) { const lab = measureLabel(R, vt, { size: 36, maxW: CW }); drawLabel(R, lab, L, TOP); top += lab.h + 56; }
    const h = BOT - 110 - top, w = Math.min(CW, Math.round(h * Math.max(a, 0.8)));
    photo(R, id, L + (CW - w) / 2, top, w, h);
    hline(g, L, L + 60, top + h + 44, rgba(T.ink, 0.6), 1);
    CLASSIC.small(R, foot, L, top + h + 86, 'left', 0.6, 18, CW);
  },
  photo2(R) {
    const ids = (R.page.mediaIds || []).slice(0, 2);
    const s = CLASSIC.photoLabel(R);
    const a = ids.map((id) => clamp(aspectOf(R, id), 0.6, 1.8));
    const area = CIH - (s ? C_BAND : 0);
    if (a.length === 2 && a[0] + a[1] >= 2.4) { // 横長 2 枚は上下に
      if (s) CLASSIC.band(R, s, CM, CM, CIW, C_BAND);
      const h = (area - CG) / 2;
      ids.forEach((id, k) => photo(R, id, CM, CBOT - area + k * (h + CG), CIW, h));
      return;
    }
    const land = a.map((x) => x > 1.05);
    if (a.length === 2 && land[0] !== land[1]) {
      // 横長と縦長: 上に横長を幅いっぱい、下の段に縦長と枠付きのラベル（写真は少しだけ切り抜く）
      const [li, pi] = land[0] ? [0, 1] : [1, 0];
      const bh = Math.round((CIH - CG) * 0.47), th = CIH - CG - bh, pw = Math.round(bh * 0.82);
      photo(R, ids[li], CM, CM, CIW, th);
      const px = li === 0 ? CM : CM + CIW - pw; // 撮った順に左上 → 右下
      photo(R, ids[pi], px, CBOT - bh, pw, bh);
      const cx = li === 0 ? CM + pw + CG : CM, cw = CIW - pw - CG;
      if (s) CLASSIC.band(R, s, cx, CBOT - bh, cw, bh);
      else CLASSIC.small(R, CLASSIC.dayHead(R), cx + cw / 2, CBOT - bh / 2, 'center', 0.55, 18, cw - 40);
      return;
    }
    // 縦長 2 枚: 横に並べ、高さはラベル帯（低め）を除いていっぱいに（少しだけ切り抜く）
    const band = s ? Math.min(300, CIH - Math.round((CIW - CG) / ((a[0] || 1) + (a[1] || 1)))) : 0;
    const rowH = Math.min(CIH - band - (s ? CG : 0), Math.round(((CIW - CG) / 2) / 0.55));
    const w2 = (CIW - CG) / 2;
    const top = s ? CM + band + CG : CM + (CIH - rowH) / 2;
    ids.forEach((id, k) => photo(R, id, CM + k * (w2 + CG), top, w2, rowH));
    if (s) CLASSIC.band(R, s, CM, CM, CIW, CBOT - rowH - CG - CM);
  },
  photo3(R) {
    const ids = R.page.mediaIds || [];
    const s = CLASSIC.photoLabel(R);
    const w = (CIW - CG) / 2;
    if (R.page.variant === 'tallLeft') {
      // 左に縦長 1 枚、右の列の上にラベル・下に 2 枚
      photo(R, ids[0], CM, CM, w, CIH);
      const x = CM + w + CG, top = CM + (s ? C_BAND : 0), h = (CBOT - top - CG) / 2;
      if (s) CLASSIC.band(R, s, x, CM, w, C_BAND, { center: true });
      photo(R, ids[1], x, top, w, h); photo(R, ids[2], x, top + h + CG, w, h);
      return;
    }
    const top = CM + (s ? C_BAND : 0), area = CBOT - top;
    if (s) CLASSIC.band(R, s, CM, CM, CIW, C_BAND);
    const th = Math.round((area - CG) * 0.54), bh = area - CG - th;
    photo(R, ids[0], CM, top, CIW, th);
    photo(R, ids[1], CM, top + th + CG, w, bh); photo(R, ids[2], CM + w + CG, top + th + CG, w, bh);
  },
  photo4(R) {
    const ids = R.page.mediaIds || [];
    const s = CLASSIC.photoLabel(R);
    const top = CM + (s ? C_BAND : 0);
    if (s) CLASSIC.band(R, s, CM, CM, CIW, C_BAND);
    const w = (CIW - CG) / 2, h = (CBOT - top - CG) / 2;
    [0, 1, 2, 3].forEach((k) => photo(R, ids[k], CM + (k % 2) * (w + CG), top + Math.floor(k / 2) * (h + CG), w, h));
  },
  // モザイク: 上にラベル帯、細いすき間で大 1 枚＋小
  photo5(R) { CLASSIC.photoMany(R, 5); },
  photo6(R) { CLASSIC.photoMany(R, 6); },
  photoMany(R, n) {
    const ids = R.page.mediaIds || [];
    const s = CLASSIC.photoLabel(R);
    const top = CM + (s ? C_BAND : 0);
    if (s) CLASSIC.band(R, s, CM, CM, CIW, C_BAND);
    mosaicRects(R, n, { x: CM, y: top, w: CIW, h: CBOT - top }, 8, R.num % 2 === 0).forEach((r, k) => photo(R, ids[k], ...r));
  },
  // コンタクトシート: ラベル帯と 3×3、下に「01 — 09・日付」
  photo9(R) {
    const ids = R.page.mediaIds || [];
    const s = CLASSIC.photoLabel(R) || 'CONTACT SHEET'; // i18n-ok（飾りの英字）
    CLASSIC.band(R, s, CM, CM, CIW, C_BAND);
    const y = CM + C_BAND + 20;
    contactRects({ x: CM + 40, y, w: CIW - 80, h: CBOT - 80 - y }, 12).forEach((r, k) => photo(R, ids[k], ...r));
    CLASSIC.small(R, [`01 — ${pad2(ids.length || 9)}`, dotDate(R.page.day)].filter(Boolean).join('  ·  '), PAGE_W / 2, CBOT - 24, 'center', 0.55, 18);
  },

  // 日記: 写真は上半分いっぱい、ひと言は大きな明朝の引用（ゴールドの“）、下に細い線と時刻・場所・気分
  journal(R) {
    const { g, T, page } = R;
    const id = page.mediaIds?.[0], meta = page.meta || {};
    const metaY = BOT - 4;
    let top;
    if (id) {
      const ph = 620;
      photo(R, id, CM, CM, CIW, ph);
      top = CM + ph + 70;
      if (meta.place) CLASSIC.small(R, meta.place, L, top, 'left', 0.6, 18, CW);
      top += 40;
    } else {
      const lab = measureLabel(R, meta.place || 'JOURNAL', { size: 44, maxW: CW }); // i18n-ok（飾りの英字）
      drawLabel(R, lab, L, TOP);
      top = TOP + lab.h + 90;
    }
    setFont(R, 'head', 120); g.fillStyle = T.accent;
    text(g, '“', L - 8, top + 96, 0);
    top += 96;
    const avail = metaY - 90 - top;
    const t = fitBody(R, page.text || '', CW, avail, 60, 34, 1.7);
    const bh = (t.lines.length - 1) * t.size * 1.7 + t.size;
    if (!id) top += Math.max(0, (avail - bh) * 0.3);
    g.fillStyle = T.ink;
    drawLines(R, t, L, top + t.size * ASC, t.size * 1.7);
    hline(g, L, R_, metaY - 44, rgba(T.ink, 0.2), 1);
    CLASSIC.small(R, [CLASSIC.dayHead(R), meta.time, moodLabel(meta)].filter(Boolean).join('  ·  '), L, metaY, 'left', 0.6, 18, CW);
  },

  // ルート: 枠付きの英字ラベルと大きな日の番号、点線でつないだ道のり、下にその日の写真の小窓
  route(R) {
    const { g, T, page } = R;
    const lab = measureLabel(R, firstPlace(R.place) || 'ROUTE', { size: 36, maxW: CW * 0.62 }); // i18n-ok（飾りの英字）
    drawLabel(R, lab, L, TOP);
    CLASSIC.small(R, CLASSIC.dayHead(R), R_, TOP + lab.h / 2 + 7, 'right', 0.55, 18, CW * 0.34);
    const y0 = TOP + lab.h + 70;
    const num = page.dayIndex ? pad2(page.dayIndex) : ''; // 日の番号は旅の日だけ
    if (num) { setFont(R, 'head', 130); g.fillStyle = T.ink; text(g, num, L - 6, y0 + 112, 0); }
    const colX = num ? L + 250 : L;
    const t = fit(R, 'head', page.title || tt('この日のルート'), { max: 48, min: 34, maxW: R_ - colX, maxLines: 2, track: 0.04, bal: true });
    g.fillStyle = T.ink;
    drawLines(R, t, colX, y0 + 112 - (t.lines.length - 1) * t.size * 1.35, t.size * 1.35);
    if (num) vline(g, colX - 36, y0, y0 + 124, rgba(T.ink, 0.6), 1);
    const ids = (page.mediaIds || []).slice(0, 3);
    const thumbsTop = routeThumbs(R, ids, L, CW, BOT - 40, CG);
    const py = y0 + 230;
    routePath(R, page.items || [], { x: L, y: py, w: CW, h: (ids.length ? thumbsTop - 90 : BOT - 80) - py }, { line: rgba(T.ink, 0.5), accent: T.ink });
  },

  summary(R) {
    const { g, T, page, trip } = R;
    const ids = (page.mediaIds || []).filter(Boolean).slice(0, 2);
    const st = statList(page.stats, trip);
    const days = page.stats?.days || tripDays(trip);
    const lab = measureLabel(R, 'THE END', { size: 40, maxW: CW });
    const t = fit(R, 'head', page.title || (days ? tt('{n}日間の旅、おしまい。', { n: days }) : tt('旅のおわりに')), { max: 52, min: 38, maxW: CW, maxLines: 2, track: 0.04, bal: true });
    const rows = Math.ceil(st.length / 2);
    let y;
    if (ids.length) {
      const ph = ids.length === 2 ? 440 : 480, w = ids.length === 2 ? (CIW - CG) / 2 : CIW;
      ids.forEach((id, k) => photo(R, id, CM + k * (w + CG), CM, w, ph));
      y = CM + ph + 72;
    } else {
      const bh = lab.h + 70 + (t.lines.length - 1) * t.size * 1.35 + t.size + 70 + rows * 200;
      y = Math.max(TOP, Math.round((TOP + BOT) / 2 - bh / 2 - 30));
    }
    drawLabel(R, lab, L, y);
    g.fillStyle = T.ink;
    const last = drawLines(R, t, L, y + lab.h + 70 + t.size * ASC, t.size * 1.35);
    statGrid(R, st, last + 70, ids.length ? BOT : last + 70 + rows * 200, {
      rule: rgba(T.ink, 0.2),
      draw: (s, i, x, yy, w, rh) => {
        CLASSIC.small(R, s.label, x, yy + 44, 'left', 0.6, 18, w);
        g.fillStyle = T.ink;
        valueText(R, s, x, yy + 44 + Math.min(104, rh - 50), w, 'head', 76, 28);
      },
    });
  },

  // 裏表紙: 最後の 1 枚と THE END、日付・日数・場所の数（締めのことばは入れない。ひと言は編集で入れたときだけ）
  back(R) {
    const { page } = R;
    const id = page.mediaIds?.[0];
    let y = 860;
    if (id) { const [w, h] = fitBox(clamp(aspectOf(R, id), 0.75, 1.33), 520, 560); photo(R, id, (PAGE_W - w) / 2, 220 + (560 - h) / 2, w, h); }
    else y = 520;
    const lab = measureLabel(R, 'THE END', { size: 34, maxW: CW }); // i18n-ok（飾りの英字）
    drawLabel(R, lab, PAGE_W / 2, y, { align: 'center' });
    const note = (page.text || '').trim();
    if (note) backText(R, y + lab.h + 90);
    CLASSIC.small(R, [backDate(R), tripStats(R)].filter(Boolean).join('  ·  '), PAGE_W / 2, note ? y + lab.h + 220 : y + lab.h + 80, 'center', 0.6, 18, CW);
    CLASSIC.small(R, 'TRAVEL MEMORY', PAGE_W / 2, BOT - 4, 'center', 0.45, 15); // i18n-ok（飾りの英字）
  },

};

// ============================================================ 共通パーツ
function contentsSub(page, trip) {
  if (page.subtitle) return page.subtitle;
  const s = page.stats || {};
  const days = s.days || page.items?.length || tripDays(trip);
  return [days ? `${days} DAYS` : '', s.places ? `${s.places} PLACES` : ''].filter(Boolean).join(' / ');
}
function createdText(page) {
  const d = page.createdAt ? new Date(page.createdAt) : new Date();
  return `${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())}`;
}
/** 最終行が 1〜2 文字だけになる「泣き別れ」を、行長を少し詰めて避ける */
function noWidow(g, s, maxW, tr, lines, size) {
  if (lines.length < 2 || Array.from(lines[lines.length - 1]).length > 2) return lines;
  for (let k = 1; k <= 4; k++) {
    const l2 = wrap(g, s, maxW - k * size, tr);
    if (l2.length !== lines.length) break;
    if (Array.from(l2[l2.length - 1]).length > 2) return l2;
  }
  return lines;
}
function fitBody(R, s, maxW, maxH, max, min, lhr = 1.8, role = 'head') {
  for (let size = max; size >= min; size -= 2) {
    setFont(R, role, size);
    const tr = size * 0.04, lines = wrap(R.g, s, maxW, tr);
    if ((lines.length - 1) * size * lhr + size <= maxH) return { size, tr, lines: noWidow(R.g, s, maxW, tr, lines, size) };
  }
  // 最小サイズでも入らないときは 26px 本文まで落とし、それでも入らなければ省略
  for (const size of [32, 28, 26]) {
    setFont(R, role, size);
    const tr = size * 0.04, lines = wrap(R.g, s, maxW, tr);
    if ((lines.length - 1) * size * lhr + size <= maxH || size === 26) {
      const n = Math.max(1, Math.floor((maxH - size) / (size * lhr)) + 1);
      return { size, tr, lines: clampLines(R.g, lines, n, maxW, tr) };
    }
  }
}
function photo3Rects(variant, topH) {
  const w = (CW - GAP) / 2;
  if (variant === 'tallLeft') { const h = (CH - GAP) / 2; return [[L, TOP, w, CH], [L + w + GAP, TOP, w, h], [L + w + GAP, TOP + h + GAP, w, h]]; }
  const bh = CH - GAP - topH;
  return [[L, TOP, CW, topH], [L, TOP + topH + GAP, w, bh], [L + w + GAP, TOP + topH + GAP, w, bh]];
}
/**
 * モザイク（写真 5・6 枚）の枠。大 1 枚（1 枚目）＋小。細いすき間 gap で区切る
 *   6 枚: 3 列 × 3 段（大は左上 2×2、右の列に 2 枚、下の段に 3 枚）
 *   5 枚: 大が横長なら上の段いっぱい＋下に 2×2、縦長・正方形なら左に 2 段分＋右に 2 枚＋下に 2 枚
 *   flip: 左右を入れ替える（ページごとに変化をつける）
 */
function mosaicRects(R, n, box, gap, flip = false) {
  const { x, y, w, h } = box, ids = R.page.mediaIds || [];
  let out;
  if (n >= 6) {
    const cw = (w - 2 * gap) / 3, rh = (h - 2 * gap) / 3;
    out = [[x, y, cw * 2 + gap, rh * 2 + gap], [x + 2 * (cw + gap), y, cw, rh], [x + 2 * (cw + gap), y + rh + gap, cw, rh],
      [x, y + 2 * (rh + gap), cw, rh], [x + cw + gap, y + 2 * (rh + gap), cw, rh], [x + 2 * (cw + gap), y + 2 * (rh + gap), cw, rh]];
  } else if (aspectOf(R, ids[0]) > 1.15) {
    const th = (h - gap) * 0.46, cw = (w - gap) / 2, rh = (h - gap - th - gap) / 2;
    const by = y + th + gap;
    out = [[x, y, w, th], [x, by, cw, rh], [x + cw + gap, by, cw, rh], [x, by + rh + gap, cw, rh], [x + cw + gap, by + rh + gap, cw, rh]];
  } else {
    const cw = (w - gap) / 2, rh = (h - 2 * gap) / 3;
    out = [[x, y, cw, rh * 2 + gap], [x + cw + gap, y, cw, rh], [x + cw + gap, y + rh + gap, cw, rh],
      [x, y + 2 * (rh + gap), cw, rh], [x + cw + gap, y + 2 * (rh + gap), cw, rh]];
  }
  return flip ? out.map(([rx, ry, rw, rh2]) => [x + w - (rx - x) - rw, ry, rw, rh2]) : out;
}
/** コンタクトシート（写真 9 枚）: 3×3 の正方形。箱の幅に合わせ、上に寄せる */
function contactRects(box, gap, center = false) {
  const s = Math.min((box.w - 2 * gap) / 3, (box.h - 2 * gap) / 3);
  const x0 = box.x + (box.w - (3 * s + 2 * gap)) / 2;
  const y0 = center ? box.y + (box.h - (3 * s + 2 * gap)) / 2 : box.y;
  return Array.from({ length: 9 }, (_, k) => [x0 + (k % 3) * (s + gap), y0 + Math.floor(k / 3) * (s + gap), s, s]);
}
/** 縦書きの地名が最小の文字（30px）で高さ h に収まるか */
function vertFits(s, h) { return !!s && Array.from(s).length * 30 * 1.15 <= h; }
/** 写真の番号付きキャプション（「1 千本鳥居 · 2 楼門 …」）。無ければ '' */
function numberedCaptions(R) {
  return (R.page.mediaIds || []).map((id, k) => { const c = captionOf(R, id); return c ? `${k + 1} ${c}` : ''; }).filter(Boolean).join('  ·  ');
}
/** 裏表紙のひと言（編集で入れたときだけ。最初は空） */
function backText(R, y, color = R.T.ink) {
  const s = (R.page.text || '').trim();
  if (!s) return;
  const f = fit(R, 'head', s, { max: 30, min: 22, maxW: CW - 120, maxLines: 2, track: 0.06, bal: true });
  R.g.fillStyle = color;
  drawLines(R, f, PAGE_W / 2, y, f.size * 1.6, 'center');
}
function gridRects() {
  const w = (CW - GAP) / 2, h = (CH - GAP) / 2;
  return [[L, TOP, w, h], [L + w + GAP, TOP, w, h], [L, TOP + h + GAP, w, h], [L + w + GAP, TOP + h + GAP, w, h]];
}
/** もくじの行（番号・タイトル・場所） */
function listRows(R, items, y0, o) {
  const { g, T } = R;
  if (!items.length) return;
  const avail = BOT - y0;
  let n = items.length, rowH = Math.min(190, avail / n);
  if (rowH < 108) { n = Math.max(1, Math.floor(avail / 108)); rowH = avail / n; }
  const tSize = rowH < 140 ? 30 : 32;
  items.slice(0, n).forEach((it, i) => {
    const y = y0 + i * rowH;
    if (o.rule && (i > 0 || o.ruleAll)) hline(g, L, R_, y, o.rule, 1);
    const base = y + (o.pop ? 50 : 62);
    const num = o.num(i, o.numX, base);
    if (num) text(g, num, o.numX, base + 4, 0);
    const t = lines1(R, 'head', tSize, it.title || '', R_ - o.textX, 0.06);
    g.fillStyle = T.ink; text(g, t.lines[0], o.textX, base, t.tr);
    if (it.place) {
      const p = lines1(R, 'label', 22, it.place, R_ - o.textX, 0.04);
      g.fillStyle = rgba(T.ink, 0.65); text(g, p.lines[0], o.textX, base + (rowH < 140 ? 40 : 46), p.tr);
    }
  });
}
/** ルート（縦の点と線） */
function routeList(R, items, y0, o) {
  const { g, T } = R;
  if (!items.length) return;
  const avail = (o.bottom ?? BOT) - y0;
  let n = items.length, rowH = clamp(avail / n, 0, 160);
  if (rowH < 96) { n = Math.max(1, Math.floor(avail / 96)); rowH = avail / n; }
  const list = items.slice(0, n);
  const dotY = (i) => y0 + i * rowH + 4;
  if (list.length > 1) vline(g, o.dotX, dotY(0), dotY(list.length - 1), o.line, o.lineW);
  const tx = o.dotX + 44, iconS = 30, maxW = R_ - tx - iconS - 24;
  list.forEach((it, i) => {
    const y = dotY(i);
    o.dot(i, o.dotX, y);
    setFont(R, o.timeRole, o.timeSize); g.fillStyle = rgba(T.ink, 0.8);
    text(g, it.time || '', L, y + o.timeSize * 0.36, o.timeSize * 0.06);
    const t = lines1(R, o.titleRole || 'head', o.titleSize, it.title || '', maxW, 0.06);
    g.fillStyle = T.ink; text(g, t.lines[0], tx, y + o.titleSize * 0.36, t.tr);
    if (it.place && it.place !== it.title) {
      const p = lines1(R, o.placeRole || 'label', o.placeSize, it.place, maxW, 0.04);
      g.fillStyle = rgba(T.ink, 0.62); text(g, p.lines[0], tx, y + o.titleSize * 0.36 + o.placeSize * 1.9, p.tr);
    }
    if (it.category) drawIcon(g, it.category, R_ - iconS, y - iconS / 2, iconS, rgba(T.ink, 0.75), R.T.id === 'pop' ? 2 : 1.5);
  });
}
/** 旅のまとめの数字（null・0 は出さない） */
function statList(s, trip) {
  s = s || {};
  const out = [];
  // text = 表示する文字列（例「12枚」「12 photos」）、value = その中で大きく描く数字の部分
  const add = (label, value, fmt) => {
    if (value === null || value === undefined || value === 0 || value === '') return;
    const v = typeof value === 'number' ? fmtNum(value) : String(value);
    out.push({ label, value: v, text: fmt ? fmt(v) : v });
  };
  add(tt('日数'), s.days ?? (tripDays(trip) || null), (n) => tt('{n}日', { n }));
  add(tt('スポット'), s.places, (n) => tt('{n}か所', { n }));
  add(tt('写真'), s.photos, (n) => tt('{n}枚', { n }));
  add(tt('記録'), s.entries, (n) => tt('{n}件', { n }));
  if (s.perPerson) add(tt('1人あたり'), money(s.perPerson, s.currency || 'JPY'));
  else if (s.total) add(tt('合計'), money(s.total, s.currency || 'JPY'));
  add(tt('いちばん多かった気分'), s.topMoodLabel ? tt(s.topMoodLabel) : '');
  return out;
}
/**
 * 数値 + 単位。s.text の中の s.value を大きく、前後（単位）を小さく描く（「12枚」「12 photos」「¥3,000」）。
 * 幅に入らなければ数値を縮め、それでも入らなければ末尾を省略する
 */
function valueText(R, s, x, y, maxW, role, size, unitSize, align = 'left') {
  const g = R.g;
  const full = s.text ?? s.value;
  const at = full.indexOf(s.value);
  let pre = at > 0 ? full.slice(0, at).trim() : '';
  let post = at >= 0 ? full.slice(at + s.value.length).trim() : '';
  let big = at >= 0 ? s.value : full;
  const ut = unitSize * 0.06, gapU = 10;
  setFont(R, role, unitSize);
  const uw = (pre ? tw(g, pre, ut) + gapU : 0) + (post ? tw(g, post, ut) + gapU : 0);
  let sz = size;
  setFont(R, role, sz);
  while (sz > 36 && tw(g, big, sz * 0.02) + uw > maxW) { sz -= 4; setFont(R, role, sz); }
  if (tw(g, big, sz * 0.02) + uw > maxW) {
    // 長い文字（気分など）は省略。単位が付いていれば単位を外す
    pre = ''; post = '';
    const a = Array.from(big);
    while (a.length && tw(g, a.join('') + '…', sz * 0.02) > maxW) a.pop();
    big = a.join('') + '…';
  }
  setFont(R, role, unitSize);
  const pw = pre ? tw(g, pre, ut) + gapU : 0, qw = post ? tw(g, post, ut) + gapU : 0;
  setFont(R, role, sz);
  const vw = tw(g, big, sz * 0.02);
  let cx = align === 'right' ? x - pw - vw - qw : x;
  if (pre) { setFont(R, role, unitSize); text(g, pre, cx, y, ut); cx += pw; }
  setFont(R, role, sz); text(g, big, cx, y, sz * 0.02); cx += vw;
  if (post) { setFont(R, role, unitSize); text(g, post, cx + gapU, y, ut); }
}
function statGrid(R, st, y0, y1, o) {
  if (!st.length) return;
  const cols = 2, w = (CW - GAP * 2) / cols, rows = Math.ceil(st.length / cols);
  const rh = Math.min(200, (y1 - y0) / rows);
  st.forEach((s, i) => {
    const x = L + (i % cols) * (w + GAP * 2), y = y0 + Math.floor(i / cols) * rh;
    hline(R.g, x, x + w, y, o.rule, 1);
    o.draw(s, i, x, y, w, rh);
  });
}

// ============================================================ 公開 API
const DRAW = { classic: CLASSIC, film: FILM, magazine: MAG, pop: POP };
const INTERIOR_SKIP = new Set(['cover', 'back']);
/** 日の扉の見出し（地名）。無ければ DAY n / 出発前などの見出し */
function openerLabel(p) { return dayTitle(p) || (p.dayIndex ? `DAY ${p.dayIndex}` : p.title || p.meta?.label || ''); }
/** そのページが属する章の地名: 直前の日の扉の見出し（ctx.pages が無ければ page.meta.place） */
/** ルートの写真の小窓（0〜3 枚）を下にそろえて並べ、上端の y を返す（写真なしなら bottom）。1 枚なら横幅の半分、2・3 枚は等分 */
function routeThumbs(R, ids, x, w, bottom, gap, draw = (id, rx, ry, rw, rh) => photo(R, id, rx, ry, rw, rh)) {
  if (!ids.length) return bottom;
  const k = ids.length, tw = (w - (Math.max(k, 2) - 1) * gap) / Math.max(k, 2), th = Math.round(tw * (k === 1 ? 0.62 : 0.72));
  ids.forEach((id, i) => draw(id, x + i * (tw + gap), bottom - th, tw, th));
  return bottom - th;
}
/** そのページに載せる写真のほかに、先に読み込んでおく写真（目次: 各章の扉の写真） */
function extraMediaIds(page, pages) {
  if (page?.type !== 'contents' || !Array.isArray(pages)) return [];
  return (page.items || []).map((it) => chapterPhoto(pages, it)).filter(Boolean);
}
/** 目次の行（items の 1 つ）に対応する章の写真: 扉の写真、無ければその章の最初の写真 */
function chapterPhoto(pages, item) {
  const i = pages.findIndex((p) => p?.id === item?.pageId);
  if (i < 0) return null;
  for (let j = i; j < pages.length; j++) {
    const p = pages[j];
    if (j > i && (p.type === 'day' || p.type === 'summary')) break;
    if (p.mediaIds?.length) return p.mediaIds[0];
  }
  return null;
}
/** 旅の日数・場所の数（まとめのページの stats から） */
function tripStats(R) {
  const st = R.pages.find((p) => p?.type === 'summary')?.stats || {};
  return [st.days ? `${st.days} DAYS` : '', st.places ? `${st.places} PLACES` : ''].filter(Boolean).join('  ·  '); // i18n-ok（飾りの英字）
}
/**
 * ルートの道のり: 予定を点線でつなぐ（地図ではなく図）。点はゆるい S 字に並べ、右に時刻・予定・場所
 *   o: { line, dot, accent, timeRole, titleRole, x0, amp }
 */
function routePath(R, items, box, o = {}) {
  const { g, T } = R;
  const list = items.slice(0, 8);
  if (!list.length) return;
  const n = list.length, step = n > 1 ? box.h / (n - 1) : 0;
  const amp = o.amp ?? Math.min(110, box.w * 0.12), x0 = box.x + amp + 12;
  const pts = list.map((_, k) => [x0 + Math.sin(k * 1.25) * amp, box.y + (n > 1 ? k * step : box.h / 2)]);
  g.save();
  g.strokeStyle = o.line || T.accent; g.lineWidth = 2; g.setLineDash([7, 9]);
  g.beginPath(); g.moveTo(...pts[0]);
  for (let k = 1; k < n; k++) {
    const [ax, ay] = pts[k - 1], [bx, by] = pts[k];
    g.bezierCurveTo(ax, ay + step * 0.5, bx, by - step * 0.5, bx, by);
  }
  g.stroke();
  g.restore();
  const textX = x0 + amp + 56, maxW = box.x + box.w - textX;
  const big = step >= 120 || n === 1;
  list.forEach((it, k) => {
    const [x, y] = pts[k];
    g.beginPath(); g.arc(x, y, 9, 0, Math.PI * 2);
    g.fillStyle = k === 0 ? (o.accent || T.accent) : (o.dot || T.ink); g.fill();
    const time = it.time || '';
    let ty = y - (big ? 14 : 4);
    if (time) { setFont(R, o.timeRole || 'label', 20); g.fillStyle = rgba(T.ink, 0.6); text(g, time, textX, ty - (big ? 22 : 0), 20 * 0.12); }
    const tt2 = lines1(R, o.titleRole || 'head', big ? 34 : 28, it.title || it.place || '', maxW - (time && !big ? 90 : 0), 0.06);
    g.fillStyle = T.ink; text(g, tt2.lines[0], textX + (time && !big ? 90 : 0), ty + (big ? 22 : 0), tt2.tr);
    if (big && it.place && it.place !== it.title) {
      const pl = lines1(R, 'label', 20, it.place, maxW, 0.04);
      g.fillStyle = rgba(T.ink, 0.6); text(g, pl.lines[0], textX, ty + 58, pl.tr);
    }
  });
}
function placeFor(page, pages) {
  if (!page) return '';
  if (page.type === 'day') return openerLabel(page);
  if (page.type === 'journal' && page.meta?.place) return page.meta.place;
  const i = Array.isArray(pages) ? pages.findIndex((p) => p?.id === page.id) : -1;
  for (let j = i - 1; j >= 0; j--) {
    const p = pages[j];
    if (p?.type === 'day') return openerLabel(p);
    if (p?.type === 'cover' || p?.type === 'contents') break;
  }
  return page.meta?.place || '';
}

export async function renderPage(canvas, page, ctx = {}) {
  const scale = ctx.scale || 1;
  const T = getSpec(ctx.theme);
  canvas.width = Math.round(PAGE_W * scale);
  canvas.height = Math.round(PAGE_H * scale);
  try { await prepareTheme(T.id); } catch { /* フォントが無くても汎用書体で描く */ }
  const tier = tierFor(scale);
  const mediaById = ctx.mediaById || new Map();
  const imgs = new Map();
  await Promise.all([...new Set([...(page?.mediaIds || []), ...extraMediaIds(page, ctx.pages)])].map(async (id) => {
    const m = id && mediaById.get(id);
    if (!m) return;
    try { imgs.set(id, await getImage(m, tier)); } catch { /* プレースホルダー */ }
  }));
  const g = canvas.getContext('2d');
  g.setTransform(scale, 0, 0, scale, 0, 0);
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  const num = ctx.pageNumber || 1;
  const R = {
    g, T, page: page || {}, trip: ctx.trip || {}, scale, num, count: ctx.pageCount || 1,
    accent: T.accents ? T.accents[(num + 1) % 2] : T.accent,
    place: placeFor(page, ctx.pages), // その章の地名（クラシックのラベル用）
    pages: Array.isArray(ctx.pages) ? ctx.pages : [], // アルバム全体（目次の写真・裏表紙の日数など）
    img: (id) => imgs.get(id) || null,
    media: (id) => mediaById.get(id) || null,
    focus: (id) => { const f = page?.focus?.[id]; return Array.isArray(f) && f.length === 2 ? [clamp(+f[0] || 0, 0, 1), clamp(+f[1] || 0, 0, 1)] : [0.5, 0.5]; },
  };
  const theme = DRAW[T.id];
  g.save();
  try {
    theme.paper(R);
    const fn = theme[R.page.type] || theme.photo1;
    fn(R);
    if (!INTERIOR_SKIP.has(R.page.type)) theme.folio(R);
  } catch (e) {
    console.error('[book] render', R.page.type, e);
    g.restore(); g.save(); g.setTransform(scale, 0, 0, scale, 0, 0);
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.shadowBlur = 0;
    theme.paper(R);
  }
  g.restore();
  return canvas;
}

export async function renderPageBlob(page, ctx = {}, { type = 'image/jpeg', quality = 0.92, scale = 1 } = {}) {
  const canvas = document.createElement('canvas');
  await renderPage(canvas, page, { ...ctx, scale });
  const blob = await new Promise((res) => canvas.toBlob(res, type, quality));
  canvas.width = canvas.height = 0;
  return blob;
}
