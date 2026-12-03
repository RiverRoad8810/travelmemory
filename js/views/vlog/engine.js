// Vlog レンダリングエンジン: タイムライン計算・キャンバス描画・再生（映像/音声同期）
import { mediaURL } from '../../db.js';
import { t as tr, lang, cjkFallback } from '../../i18n.js';

// テロップのフォント。同梱の丸ゴシックは日本語の字形・文字だけなので、
// 中国語・韓国語では端末の中国語/韓国語フォントを先にする（簡体字・ハングルの欠けや日本字形を避ける）
const JA_ROUNDED = '"M PLUS Rounded 1c", "Hiragino Maru Gothic ProN", "Hiragino Sans", "Noto Sans JP", "Yu Gothic UI"';
export const FONT = /^(zh|ko)/.test(lang)
  ? `${cjkFallback('sans').slice(2)}, system-ui, sans-serif`
  : `${JA_ROUNDED}${cjkFallback('sans')}, system-ui, sans-serif`;
/** 縦横比 → 出力解像度 */
export const ASPECTS = { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [720, 720] };
export const FADE = 0.6;        // クロスフェード秒
export const TITLE_DUR = 3;     // タイトルカード秒
export const END_DUR = 3.5;     // エンディング秒
const OUTRO_FADE = 0.8;         // 最後の暗転
const INTRO_FADE = 0.4;         // 最初のフェードイン

export const DEFAULT_SETTINGS = {
  aspect: '16:9',
  titleOn: true, titleText: '',
  endOn: true, endText: tr('Thanks for watching!\nご覧いただきありがとうございました'),
  bgmVolume: 0.5, keepAudio: true, videoVolume: 1,
  style: '',   // テキストの見た目: '' = 標準 / 'pop' / 'calm' / 'genki'（思い出ムービーの雰囲気）
};

/** 雰囲気ごとの配色（アプリのコーラル・空色・お日さま黄色・インク） */
const INK = '#2a2440', CORAL = '#f04e2a', SKY = '#2e9bff', SUN = '#ffc93c';
export const STYLES = {
  pop:   { card: [CORAL, '#ff8a5c'], cardText: '#fff', accent: SUN, capBg: '#fff', capText: INK, capLine: CORAL, dots: SUN },
  calm:  { card: [INK, '#3d4f7a'], cardText: '#fff', accent: SKY, capBg: null, capText: '#fff', capLine: null, dots: SKY },
  genki: { card: [SUN, '#ffb020'], cardText: INK, accent: CORAL, capBg: SUN, capText: INK, capLine: INK, dots: CORAL },
};

/** テキストだけのクリップ（日付カードなど）か */
export const isTextClip = (c) => c?.kind === 'text';

/** 有効な尺（秒）。不明なら null */
export function knownDuration(m) {
  return m && Number.isFinite(m.duration) && m.duration > 0.05 ? m.duration : null;
}

/** クリップの長さ（秒） */
export function clipLength(c) {
  if (c.kind === 'text') return Math.max(0.5, Number(c.duration) || 2);
  if (c.kind === 'video') return Math.max(0.3, (c.end ?? 0) - (c.start ?? 0));
  return Math.max(0.5, Number(c.duration) || 3);
}

/** vlog → セグメント列（タイトル / クリップ / エンド）と全体尺 */
export function buildTimeline(vlog, mediaMap) {
  const S = vlog.settings;
  const segs = [];
  let tEnd = 0;
  const push = (seg, fade) => {
    const prev = segs.at(-1);
    const ov = prev && fade ? Math.min(FADE, seg.dur / 2, prev.dur / 2) : 0;
    seg.start = Math.max(0, tEnd - ov);
    seg.fadeIn = ov;
    seg.end = seg.start + seg.dur;
    tEnd = seg.end;
    segs.push(seg);
  };
  if (S.titleOn && S.titleText.trim()) push({ type: 'title', dur: TITLE_DUR }, false);
  for (const c of vlog.clips) {
    if (!isTextClip(c) && !mediaMap.has(c.mediaId)) continue;
    push({ type: 'clip', clip: c, dur: clipLength(c) }, c.transition === 'fade');
  }
  if (S.endOn && S.endText.trim()) push({ type: 'end', dur: END_DUR }, true);
  return { segs, total: tEnd };
}

// ---------------- 描画ヘルパー ----------------
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const easeOut = (p) => 1 - Math.pow(1 - p, 3);

function hash(str) {
  let x = 0;
  for (let i = 0; i < str.length; i++) x = (x * 31 + str.charCodeAt(i)) | 0;
  return Math.abs(x);
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** 途中で折らない語（英数字・ラテン文字・ハングル） */
const WORD = /[A-Za-z0-9'’.,!?:;&()\-\u00C0-\u024F\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]+/gu;

/** 日本語対応の折り返し（日本語・中国語は文字単位、英単語・ハングルの語はなるべく保持） */
export function wrapLines(ctx, text, maxW, maxLines = 4) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    const tokens = para.match(/[A-Za-z0-9'’.,!?:;&()\-\u00C0-\u024F\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]+\s*|\s+|./gu) || [''];
    for (const tok of tokens) {
      const test = line + tok;
      if (ctx.measureText(test).width <= maxW || !line) {
        // 単体で長すぎるトークンは文字分割
        if (!line && ctx.measureText(tok).width > maxW) {
          for (const ch of tok) {
            if (ctx.measureText(line + ch).width > maxW && line) { out.push(line); line = ch; } else line += ch;
          }
        } else line = test;
      } else { out.push(line.trimEnd()); line = tok.trimStart(); }
    }
    out.push(line.trimEnd());
  }
  if (out.length > maxLines) { const cut = out.slice(0, maxLines); cut[maxLines - 1] += '…'; return cut; }
  return out;
}

/**
 * 文字を測って、maxLines 行に収まるまで文字サイズを縮める（英語など長い文向け。最小は size × min）。
 * ctx.font を決まったサイズに設定して { fs, lines } を返す
 */
function fitText(ctx, text, maxW, maxLines, size, weight, min = 0.62) {
  let fs = size;
  for (let i = 0; i < 8; i++) {
    ctx.font = `${weight} ${fs}px ${FONT}`;
    const all = wrapLines(ctx, text, maxW, Infinity);
    // 行数が収まり、単語の途中で折れていない（＝1 語が幅を超えていない）なら確定
    const wordTooLong = (String(text).match(WORD) || []).some((w) => ctx.measureText(w).width > maxW);
    if ((all.length <= maxLines && !wordTooLong) || fs <= Math.ceil(size * min)) break;
    fs = Math.max(Math.ceil(size * min), Math.round(fs * 0.9));
  }
  ctx.font = `${weight} ${fs}px ${FONT}`;
  return { fs, lines: wrapLines(ctx, text, maxW, maxLines) };
}

/** cover フィットで描画（zoom ≥ 1, pan -1..1） */
function drawCover(ctx, src, sw, sh, W, H, zoom = 1, panX = 0, panY = 0) {
  if (!sw || !sh) return;
  const s = Math.max(W / sw, H / sh) * zoom;
  const dw = sw * s, dh = sh * s;
  const ox = (dw - W) / 2, oy = (dh - H) / 2;
  const dx = -ox + clamp(panX, -1, 1) * ox;
  const dy = -oy + clamp(panY, -1, 1) * oy;
  ctx.drawImage(src, dx, dy, dw, dh);
}

function drawCaption(ctx, text, pos, W, H, alpha, style) {
  if (!text || !text.trim() || alpha <= 0) return;
  const st = STYLES[style];
  if (st) { drawStyledCaption(ctx, text, pos, W, H, alpha, st); return; }
  const base = Math.min(W, H);
  ctx.save();
  const { fs, lines } = fitText(ctx, text.trim(), W * 0.82, 3, Math.round(base * 0.052), 700);
  const lh = fs * 1.38;
  const padX = fs * 0.75, padY = fs * 0.5;
  const tw = Math.max(...lines.map((l) => ctx.measureText(l).width));
  const bw = tw + padX * 2, bh = lines.length * lh + padY * 2;
  const margin = H * 0.07;
  const y = pos === 'top' ? margin : pos === 'middle' ? (H - bh) / 2 : H - margin - bh;
  const x = (W - bw) / 2;
  ctx.globalAlpha *= alpha;
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  roundRect(ctx, x, y, bw, bh, fs * 0.5);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0,0,0,0.65)';
  ctx.shadowBlur = fs * 0.25;
  ctx.shadowOffsetY = Math.max(1, fs * 0.05);
  lines.forEach((l, i) => ctx.fillText(l, W / 2, y + padY + lh * (i + 0.5)));
  ctx.restore();
}

/** 雰囲気つきキャプション: ポップ=白いピル / 元気=黄色いピル / しっとり=文字だけ */
function drawStyledCaption(ctx, text, pos, W, H, alpha, st) {
  const base = Math.min(W, H);
  ctx.save();
  const { fs, lines } = fitText(ctx, text.trim(), W * 0.8, 3, Math.round(base * (st.capBg ? 0.05 : 0.054)), 800);
  const lh = fs * 1.36;
  const padX = fs * 0.85, padY = fs * 0.45;
  const tw = Math.max(...lines.map((l) => ctx.measureText(l).width));
  const bw = tw + padX * 2, bh = lines.length * lh + padY * 2;
  const margin = H * 0.08;
  const y = pos === 'top' ? margin : pos === 'middle' ? (H - bh) / 2 : H - margin - bh;
  const x = (W - bw) / 2;
  ctx.globalAlpha *= alpha;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (st.capBg) {
    const lw = Math.max(2, fs * 0.12);
    ctx.fillStyle = st.capLine || INK;
    roundRect(ctx, x, y + lw * 1.6, bw, bh, Math.min(bh / 2, fs * 1.1)); // 下にずらした影（ポップな縁取り）
    ctx.fill();
    ctx.fillStyle = st.capBg;
    roundRect(ctx, x, y, bw, bh, Math.min(bh / 2, fs * 1.1));
    ctx.fill();
    ctx.lineWidth = lw;
    ctx.strokeStyle = st.capLine || INK;
    ctx.stroke();
    ctx.fillStyle = st.capText;
  } else {
    ctx.font = `500 ${fs}px ${FONT}`;
    ctx.fillStyle = st.capText;
    ctx.shadowColor = 'rgba(0,0,0,0.75)';
    ctx.shadowBlur = fs * 0.4;
    ctx.shadowOffsetY = Math.max(1, fs * 0.06);
  }
  lines.forEach((l, i) => ctx.fillText(l, W / 2, y + padY + lh * (i + 0.5)));
  ctx.restore();
}

/** 日付カードなどのテキストクリップ: 1行目を大きく（例 DAY 1）、2行目以降を小さく */
function drawTextCard(ctx, W, H, local, dur, text, styleKey, still) {
  const st = STYLES[styleKey] || STYLES.pop;
  const base = Math.min(W, H);
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, st.card[0]); g.addColorStop(1, st.card[1]);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // 水玉の飾り
  const p = clamp(local / Math.max(0.5, dur));
  ctx.save();
  ctx.fillStyle = st.dots;
  ctx.globalAlpha *= 0.28;
  const dots = [[0.1, 0.16, 0.09], [0.88, 0.22, 0.06], [0.82, 0.84, 0.12], [0.16, 0.86, 0.05], [0.5, 0.06, 0.035]];
  for (const [dx, dy, r] of dots) {
    ctx.beginPath();
    ctx.arc(dx * W, dy * H + (still ? 0 : (p - 0.5) * base * 0.04), r * base, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  const a = still ? 1 : easeOut(clamp(local / 0.5));
  const [main = '', ...rest] = String(text || '').trim().split('\n');
  const subs = rest.map((s) => s.trim()).filter(Boolean);
  ctx.save();
  ctx.globalAlpha *= a;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const { fs: fm, lines: mainLines } = fitText(ctx, main, W * 0.86, 2, Math.round(base * 0.13), 800, 0.5);
  const fs = Math.round(base * 0.048);
  const blockH = mainLines.length * fm * 1.1 + (subs.length ? fm * 0.5 + subs.length * fs * 1.6 : 0);
  let y = H / 2 - blockH / 2 + (1 - a) * H * 0.04;
  // 見出し（インクの影つき）
  for (const l of mainLines) {
    ctx.fillStyle = st.cardText === '#fff' ? 'rgba(42,36,64,0.55)' : 'rgba(255,255,255,0.6)';
    ctx.fillText(l, W / 2 + fm * 0.05, y + fm * 0.55 + fm * 0.07);
    ctx.fillStyle = st.cardText;
    ctx.fillText(l, W / 2, y + fm * 0.55);
    y += fm * 1.1;
  }
  if (subs.length) {
    y += fm * 0.2;
    ctx.fillStyle = st.accent;
    const lw = base * 0.1 * a;
    roundRect(ctx, W / 2 - lw / 2, y, lw, Math.max(3, base * 0.008), Math.max(1.5, base * 0.004));
    ctx.fill();
    y += fm * 0.3;
    ctx.fillStyle = st.cardText;
    ctx.font = `800 ${fs}px ${FONT}`;
    for (const l of subs) {
      for (const w of wrapLines(ctx, l, W * 0.84, 2)) { ctx.fillText(w, W / 2, y + fs * 0.8); y += fs * 1.6; }
    }
  }
  ctx.restore();
}

function drawCard(ctx, W, H, local, dur, text, bg, variant, still, styleKey) {
  const st = STYLES[styleKey];
  const base = Math.min(W, H);
  // 背景
  if (bg) {
    const p = local / dur;
    drawCover(ctx, bg.src, bg.w, bg.h, W, H, 1.06 + 0.06 * p, 0, 0);
    ctx.fillStyle = 'rgba(8,14,20,0.58)';
    ctx.fillRect(0, 0, W, H);
  } else if (st) {
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, st.card[0]); g.addColorStop(1, st.card[1]);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  } else {
    const g = ctx.createLinearGradient(0, 0, W, H);
    if (variant === 'title') { g.addColorStop(0, '#0f766e'); g.addColorStop(1, '#1e3a5f'); }
    else { g.addColorStop(0, '#1f2937'); g.addColorStop(1, '#0f3b38'); }
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }
  // ビネット
  const v = ctx.createRadialGradient(W / 2, H / 2, base * 0.2, W / 2, H / 2, Math.max(W, H) * 0.75);
  v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,0.45)');
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, W, H);

  const a = still ? 1 : easeOut(clamp(local / 0.9));
  const lift = (1 - a) * H * 0.03;
  const [main = '', ...rest] = String(text).trim().split('\n');
  ctx.save();
  ctx.globalAlpha *= a;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff';
  ctx.shadowColor = 'rgba(0,0,0,0.5)';
  ctx.shadowBlur = base * 0.02;
  const { fs: fm, lines: mainLines } = fitText(ctx, main, W * 0.84, 3, Math.round(base * (variant === 'title' ? 0.085 : 0.07)), 800);
  const fs = Math.round(base * 0.04);
  const subLines = rest.filter((s) => s.trim());
  const gap = fm * 0.55;
  const blockH = mainLines.length * fm * 1.2 + (subLines.length ? gap * 2 + subLines.length * fs * 1.5 : 0);
  let y = H / 2 - blockH / 2 + lift;
  for (const l of mainLines) { ctx.fillText(l, W / 2, y + fm * 0.6); y += fm * 1.2; }
  if (subLines.length) {
    y += gap * 0.6;
    ctx.shadowBlur = 0;
    ctx.fillStyle = st ? st.accent : '#f59e0b';
    const lw = base * 0.08 * a;
    ctx.fillRect(W / 2 - lw / 2, y, lw, Math.max(2, base * 0.004));
    y += gap * 1.4;
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.shadowBlur = base * 0.015;
    ctx.font = `500 ${fs}px ${FONT}`;
    for (const l of subLines) {
      for (const w of wrapLines(ctx, l, W * 0.86, 2)) { ctx.fillText(w, W / 2, y + fs * 0.6); y += fs * 1.5; }
    }
  }
  ctx.restore();
}

/** 'seeked' を待って currentTime を設定（タイムアウト付き） */
export function seekVideo(v, time) {
  return new Promise((resolve) => {
    if (v.readyState >= 1 && Math.abs(v.currentTime - time) < 0.01 && !v.seeking) { resolve(); return; }
    let done = false;
    const fin = () => { if (done) return; done = true; v.removeEventListener('seeked', fin); v.removeEventListener('error', fin); clearTimeout(tm); resolve(); };
    const tm = setTimeout(fin, 2500);
    v.addEventListener('seeked', fin);
    v.addEventListener('error', fin);
    const go = () => { try { v.currentTime = time; } catch { fin(); } };
    if (v.readyState >= 1) go();
    else v.addEventListener('loadedmetadata', go, { once: true });
  });
}

// ---------------- Player ----------------
export class Player {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {HTMLElement} host 動画要素を置く不可視コンテナ
   */
  constructor(canvas, host) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.host = host;
    this.t = 0;
    this.total = 0;
    this.segs = [];
    this.playing = false;
    this.videos = new Map();   // clip.id -> {v, gain, mediaId}
    this.images = new Map();   // mediaId -> {src, w, h} | null（読込中/失敗）
    this.thumbs = new Map();   // mediaId -> {src, w, h}
    this.durations = new Map(); // mediaId -> 実測尺
    this.loading = new Map();  // key -> Promise
    this.bgm = null;           // {el, url, blob, gain}
    this.actx = null;
    this.seekGen = 0;
    this.onTime = null; this.onState = null; this.onEnd = null; this.onMeta = null;
    this._redrawQueued = false;
    this._loop = this._loop.bind(this);
  }

  // ---- データ反映 ----
  setData(vlog, mediaMap) {
    this.vlog = vlog;
    this.mediaMap = mediaMap;
    const [W, H] = ASPECTS[vlog.settings.aspect] || ASPECTS['16:9'];
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; }
    const tl = buildTimeline(vlog, mediaMap);
    this.segs = tl.segs;
    this.total = tl.total;
    if (this.t > this.total) this.t = this.total;

    // 動画要素の同期
    const live = new Set();
    for (const c of vlog.clips) {
      const m = mediaMap.get(c.mediaId);
      if (!m) continue;
      if (c.kind === 'video') { live.add(c.id); if (!this.videos.has(c.id)) this._createVideo(c, m); }
      else this._loadImage(m);
      this._loadThumb(m);
    }
    for (const [id, o] of this.videos) if (!live.has(id)) this._removeVideo(id, o);
    // タイトル背景用の画像
    const bgClip = this._cardBgClip('title');
    if (bgClip) this._loadImage(mediaMap.get(bgClip.mediaId));

    // BGM
    if ((vlog.bgm || null) !== (this.bgm?.blob || null)) this._setBgm(vlog.bgm || null);

    if (this.playing) {
      if (this.t >= this.total) { this.pause(); this.onEnd?.(); }
      else this.t0 = performance.now() - this.t * 1000;
    } else this.requestRedraw();
  }

  _createVideo(c, m) {
    const v = document.createElement('video');
    v.preload = 'auto';
    v.playsInline = true;
    v.setAttribute('playsinline', '');
    v.muted = false;
    v.src = mediaURL(m, 'full');
    const o = { v, gain: null, mediaId: m.id };
    // MediaRecorder 製 WebM などは duration=Infinity になるので末尾シークで実尺を得る
    let probing = false;
    const gotDur = () => {
      if (!Number.isFinite(v.duration) || v.duration <= 0 || this.durations.has(m.id)) return;
      this.durations.set(m.id, v.duration);
      if (probing) { probing = false; try { v.currentTime = c.start || 0; } catch {} }
      this.onMeta?.(m.id, v.duration);
    };
    v.addEventListener('loadedmetadata', () => {
      if (v.duration === Infinity && !this.durations.has(m.id)) { probing = true; try { v.currentTime = 1e7; } catch {} }
      else gotDur();
    });
    v.addEventListener('durationchange', gotDur);
    const redraw = () => { if (!this.playing) this.requestRedraw(); };
    v.addEventListener('loadeddata', redraw);
    v.addEventListener('seeked', redraw);
    this.host.append(v);
    this.videos.set(c.id, o);
    if (this.actx) this._routeVideo(o);
  }

  _removeVideo(id, o) {
    try { o.v.pause(); } catch {}
    try { o.gain?.disconnect(); } catch {}
    o.v.removeAttribute('src');
    try { o.v.load(); } catch {}
    o.v.remove();
    this.videos.delete(id);
  }

  _loadImage(m) {
    if (!m || m.type !== 'image') return;
    const key = 'img:' + m.id;
    if (this.images.has(m.id) || this.loading.has(key)) return;
    const p = loadScaled(mediaURL(m, 'full'), 1920).then((r) => {
      this.images.set(m.id, r);
      this.loading.delete(key);
      if (!this.playing) this.requestRedraw();
    });
    this.loading.set(key, p);
  }

  _loadThumb(m) {
    const key = 'th:' + m.id;
    if (this.thumbs.has(m.id) || this.loading.has(key) || !m.thumb) return;
    const p = loadScaled(mediaURL(m, 'thumb'), 640).then((r) => {
      this.thumbs.set(m.id, r);
      this.loading.delete(key);
      if (!this.playing) this.requestRedraw();
    });
    this.loading.set(key, p);
  }

  /** 画像読み込みの完了を待つ */
  async ready() {
    await Promise.all([...this.loading.values()]);
    await Promise.all([...this.videos.values()].map(({ v }) => v.readyState >= 1 ? null : new Promise((r) => {
      const fin = () => { clearTimeout(tm); r(); };
      const tm = setTimeout(fin, 4000);
      v.addEventListener('loadedmetadata', fin, { once: true });
      v.addEventListener('error', fin, { once: true });
    })));
  }

  _setBgm(blob) {
    if (this.bgm) {
      try { this.bgm.el.pause(); } catch {}
      try { this.bgm.gain?.disconnect(); } catch {}
      this.bgm.el.removeAttribute('src');
      URL.revokeObjectURL(this.bgm.url);
      this.bgm = null;
    }
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const el = new Audio();
    el.preload = 'auto';
    el.loop = true;
    el.src = url;
    this.bgm = { el, url, blob, gain: null };
    if (this.actx) this._routeBgm();
    if (this.playing) this._syncBgm(this.t, true);
  }

  // ---- 音声 ----
  /** AudioContext を用意（ユーザー操作中に呼ぶ） */
  ensureAudio() {
    if (this.actx) { if (this.actx.state === 'suspended') this.actx.resume().catch(() => {}); return this.actx; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      this.actx = new AC();
      this.master = this.actx.createGain();
      this.monitor = this.actx.createGain();
      this.master.connect(this.monitor).connect(this.actx.destination);
      for (const o of this.videos.values()) this._routeVideo(o);
      if (this.bgm) this._routeBgm();
    } catch (e) {
      console.warn('AudioContext 初期化失敗', e);
      this.actx = null;
    }
    return this.actx;
  }

  _routeVideo(o) {
    try {
      const src = this.actx.createMediaElementSource(o.v);
      o.gain = this.actx.createGain();
      src.connect(o.gain).connect(this.master);
    } catch (e) { console.warn(e); }
  }

  _routeBgm() {
    try {
      const src = this.actx.createMediaElementSource(this.bgm.el);
      this.bgm.gain = this.actx.createGain();
      src.connect(this.bgm.gain).connect(this.master);
    } catch (e) { console.warn(e); }
  }

  _setVol(o, el, val) {
    val = clamp(val, 0, 1);
    if (o.gain) { if (Math.abs(o.gain.gain.value - val) > 0.001) o.gain.gain.value = val; }
    else el.volume = val;
  }

  _syncBgm(t, force = false) {
    const b = this.bgm;
    if (!b) return;
    const S = this.vlog.settings;
    const fade = Math.min(clamp(t / 1), clamp((this.total - t) / 2));
    this._setVol(b, b.el, S.bgmVolume * fade);
    if (!this.playing) { if (!b.el.paused) b.el.pause(); return; }
    const d = b.el.duration;
    const want = Number.isFinite(d) && d > 0 ? t % d : t;
    if (force || (b.el.paused && b.el.readyState >= 1)) {
      try { b.el.currentTime = want; } catch {}
      b.el.play().catch(() => {});
    } else if (Number.isFinite(d) && Math.abs(b.el.currentTime - want) > 0.4 && Math.abs(Math.abs(b.el.currentTime - want) - d) > 0.4) {
      try { b.el.currentTime = want; } catch {}
    }
  }

  /** 書き出し用: 音声出力ストリーム。monitor でスピーカー出力を切替 */
  createAudioStream() {
    if (!this.ensureAudio()) return null;
    const dest = this.actx.createMediaStreamDestination();
    this.master.connect(dest);
    return dest;
  }
  releaseAudioStream(dest) { try { this.master.disconnect(dest); } catch {} }
  setMonitor(on) { if (this.monitor) this.monitor.gain.value = on ? 1 : 0; }

  // ---- 再生制御 ----
  play() {
    if (!this.total || this.playing) return;
    if (this.t >= this.total - 0.05) this.t = 0;
    this.ensureAudio();
    this.playing = true;
    this.t0 = performance.now() - this.t * 1000;
    this._syncVideos(this.t, true);
    this._syncBgm(this.t, true);
    this.raf = requestAnimationFrame(this._loop);
    // rAF が止まる環境（非表示ペイン等）向けのタイマー予備駆動
    clearInterval(this.iv);
    this.iv = setInterval(() => { if (performance.now() - (this.lastTick || 0) > 80) this._tick(); }, 40);
    this.onState?.(true);
  }

  pause() {
    const was = this.playing;
    this.playing = false;
    cancelAnimationFrame(this.raf);
    clearInterval(this.iv);
    for (const { v } of this.videos.values()) if (!v.paused) v.pause();
    if (this.bgm && !this.bgm.el.paused) this.bgm.el.pause();
    if (was) this.onState?.(false);
  }

  toggle() { if (this.playing) this.pause(); else this.play(); }

  /** 指定時刻へ移動。停止中は該当動画の seeked を待ってから描画 */
  async seek(t) {
    t = clamp(t, 0, this.total);
    this.t = t;
    if (this.playing) {
      this.t0 = performance.now() - t * 1000;
      this._syncVideos(t, true);
      this._syncBgm(t, true);
      return;
    }
    const gen = ++this.seekGen;
    this.draw(t);
    this.onTime?.(t);
    const ps = [];
    for (const s of this.segs) {
      if (s.type !== 'clip' || s.clip.kind !== 'video') continue;
      const o = this.videos.get(s.clip.id);
      if (!o) continue;
      const active = t >= s.start && t < s.end;
      const upcoming = !active && s.start > t && s.start - t < 1.5;
      if (active) ps.push(seekVideo(o.v, s.clip.start + (t - s.start)));
      else if (upcoming) ps.push(seekVideo(o.v, s.clip.start));
    }
    await Promise.all(ps);
    if (gen === this.seekGen && !this.playing) this.draw(this.t);
  }

  _loop() {
    if (!this.playing) return;
    this._tick();
    if (this.playing) this.raf = requestAnimationFrame(this._loop);
  }

  _tick() {
    if (!this.playing) return;
    this.lastTick = performance.now();
    const t = (performance.now() - this.t0) / 1000;
    if (t >= this.total) {
      this.t = this.total;
      this.draw(Math.max(0, this.total - 0.001));
      this.onTime?.(this.total);
      this.pause();
      this.onEnd?.();
      return;
    }
    this.t = t;
    this._syncVideos(t, false);
    this._syncBgm(t);
    this.draw(t);
    this.onTime?.(t);
  }

  _syncVideos(t, force) {
    const S = this.vlog.settings;
    const vol = S.keepAudio ? S.videoVolume : 0;
    for (const s of this.segs) {
      if (s.type !== 'clip' || s.clip.kind !== 'video') continue;
      const o = this.videos.get(s.clip.id);
      if (!o) continue;
      const v = o.v;
      const active = t >= s.start && t < s.end;
      if (active && this.playing) {
        const local = t - s.start;
        const desired = s.clip.start + local;
        // 入り/出のクロスフェードで音量もなめらかに
        const next = this.segs[this.segs.indexOf(s) + 1];
        let a = s.fadeIn ? clamp(local / s.fadeIn) : 1;
        if (next && next.fadeIn && t > next.start) a *= 1 - clamp((t - next.start) / next.fadeIn);
        this._setVol(o, v, vol * a);
        if (v.paused) {
          if (force || Math.abs(v.currentTime - desired) > 0.15) { try { v.currentTime = desired; } catch {} }
          if (!v.ended || force) v.play().catch(() => { v.muted = true; v.play().catch(() => {}); });
        } else if (!v.seeking && (force || Math.abs(v.currentTime - desired) > 0.5)) {
          try { v.currentTime = desired; } catch {}
        }
      } else {
        if (!v.paused) v.pause();
        // 直前にプリロール（頭出し）
        if (s.start > t && s.start - t < 1.5 && !v.seeking && Math.abs(v.currentTime - s.clip.start) > 0.05 && v.readyState >= 1) {
          try { v.currentTime = s.clip.start; } catch {}
        }
      }
    }
  }

  requestRedraw() {
    if (this._redrawQueued) return;
    this._redrawQueued = true;
    requestAnimationFrame(() => { this._redrawQueued = false; if (!this.playing) this.draw(this.t); });
  }

  // ---- 描画 ----
  _cardBgClip(kind) {
    const clips = (this.vlog?.clips || []).filter((c) => c.kind === 'image' && this.mediaMap?.has(c.mediaId));
    return kind === 'title' ? clips[0] : clips.at(-1);
  }

  _visual(mediaId, clip) {
    if (clip?.kind === 'video') {
      const o = this.videos.get(clip.id);
      if (o && o.v.readyState >= 2 && o.v.videoWidth) return { src: o.v, w: o.v.videoWidth, h: o.v.videoHeight };
      return this.thumbs.get(mediaId) || null;
    }
    return this.images.get(mediaId) || this.thumbs.get(mediaId) || null;
  }

  draw(t) {
    const g = this.g;
    const W = this.canvas.width, H = this.canvas.height;
    g.save();
    g.globalAlpha = 1;
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    if (!this.segs.length) {
      g.fillStyle = 'rgba(255,255,255,0.7)';
      g.font = `600 ${Math.round(Math.min(W, H) * 0.045)}px ${FONT}`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(tr('素材をタイムラインに追加してください'), W / 2, H / 2);
      g.restore();
      return;
    }
    const tt = Math.min(t, this.total - 0.001);
    const active = this.segs.filter((s) => tt >= s.start && tt < s.end);
    active.forEach((s, i) => {
      const local = tt - s.start;
      g.globalAlpha = i === 0 || !s.fadeIn ? 1 : easeInOutSine(clamp(local / s.fadeIn));
      this._drawSeg(s, local, W, H);
    });
    g.globalAlpha = 1;
    // 冒頭のフェードイン・最後の暗転
    const black = Math.max(this.playing ? 1 - clamp(tt / INTRO_FADE) : 0, 1 - clamp((this.total - tt) / OUTRO_FADE));
    if (black > 0) { g.fillStyle = `rgba(0,0,0,${black})`; g.fillRect(0, 0, W, H); }
    g.restore();
  }

  _drawSeg(s, local, W, H) {
    const g = this.g;
    const S = this.vlog.settings;
    if (s.type === 'title' || s.type === 'end') {
      const bgClip = this._cardBgClip(s.type);
      const bg = bgClip ? (this.images.get(bgClip.mediaId) || this.thumbs.get(bgClip.mediaId)) : null;
      drawCard(g, W, H, local, s.dur, s.type === 'title' ? S.titleText : S.endText, bg, s.type, !this.playing, S.style);
      return;
    }
    const c = s.clip;
    if (isTextClip(c)) { drawTextCard(g, W, H, local, s.dur, c.text, S.style, !this.playing); return; }
    const vis = this._visual(c.mediaId, c);
    if (vis) {
      const p = clamp(local / s.dur);
      let zoom = 1, px = 0, py = 0;
      if (c.kind === 'image' && c.motion && c.motion !== 'none') {
        const k = 0.16;
        zoom = c.motion === 'in' ? 1 + k * p : 1 + k * (1 - p);
        const dirs = [[1, 0.4], [-1, 0.3], [0.5, -1], [-0.6, -0.8]];
        const [dx, dy] = dirs[hash(c.id) % dirs.length];
        const q = c.motion === 'in' ? p : 1 - p;
        px = dx * q * 0.9; py = dy * q * 0.9;
      }
      drawCover(g, vis.src, vis.w, vis.h, W, H, zoom, px, py);
    } else {
      g.fillStyle = '#222';
      g.fillRect(0, 0, W, H);
    }
    if (c.caption) {
      const ca = this.playing ? Math.min(clamp(local / 0.45), clamp((s.dur - local) / 0.35)) : 1;
      drawCaption(g, c.caption, c.captionPos || 'bottom', W, H, ca, S.style);
    }
  }

  /** 現在時刻のクリップ */
  clipAt(t) {
    const tt = Math.min(t, this.total - 0.001);
    const act = this.segs.filter((s) => s.type === 'clip' && tt >= s.start && tt < s.end);
    return act.at(-1)?.clip || null;
  }
  segOf(clipId) { return this.segs.find((s) => s.clip?.id === clipId) || null; }

  destroy() {
    this.pause();
    for (const [id, o] of [...this.videos]) this._removeVideo(id, o);
    this._setBgm(null);
    for (const r of [...this.images.values(), ...this.thumbs.values()]) r?.src?.close?.();
    if (this.actx) { this.actx.close().catch(() => {}); this.actx = null; }
  }
}

function easeInOutSine(p) { return -(Math.cos(Math.PI * p) - 1) / 2; }

/** 画像を読み込み、長辺 maxSide に縮小したキャンバスを返す */
async function loadScaled(url, maxSide) {
  if (!url) return null;
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) return null;
    const s = Math.min(1, maxSide / Math.max(w, h));
    if (s >= 1) return { src: img, w, h };
    const c = document.createElement('canvas');
    c.width = Math.round(w * s); c.height = Math.round(h * s);
    const cx = c.getContext('2d');
    cx.imageSmoothingQuality = 'high';
    cx.drawImage(img, 0, 0, c.width, c.height);
    return { src: c, w: c.width, h: c.height };
  } catch {
    return null;
  }
}
