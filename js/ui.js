// UI ヘルパー（全機能共通）
import { locale, t as tr } from './i18n.js';

// ネイティブの append/prepend/replaceChildren/after/before は null を "null" 文字列として描画してしまう。
// `cond ? el : null` を安全に渡せるよう、null/undefined/false を無視するようにする。
for (const proto of [Element.prototype, DocumentFragment.prototype]) {
  for (const name of ['append', 'prepend', 'replaceChildren', 'after', 'before']) {
    const orig = proto[name];
    if (!orig || orig.__tmSafe) continue;
    const safe = function (...nodes) { return orig.apply(this, nodes.filter((n) => n != null && n !== false)); };
    safe.__tmSafe = true;
    proto[name] = safe;
  }
}

/**
 * DOM 生成: h('div.card#main', {onclick, style:{}, dataset:{}}, child, [children], 'text')
 * 属性に on* を渡すとイベント登録。null/false の子は無視。
 */
export function h(sel, attrs, ...children) {
  if (attrs == null) attrs = {};
  else if (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) {
    children.unshift(attrs); attrs = {};
  }
  const [, tag = 'div', rest = ''] = sel.match(/^([a-z0-9-]*)(.*)$/i);
  const el = document.createElement(tag || 'div');
  for (const part of rest.match(/[.#][^.#]+/g) || []) {
    if (part[0] === '.') el.classList.add(part.slice(1)); else el.id = part.slice(1);
  }
  append(el, children); // 先に子を追加（select の value を正しく反映させるため）
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'style' && typeof v === 'object') {
      for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv; }
    }
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'class') el.className = [el.className, v].filter(Boolean).join(' ');
    else if (k in el && k !== 'list' && k !== 'form') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  return el;
}
function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** アイコン（インライン SVG, stroke 系）。name は ICONS のキー */
const ICONS = {
  plan: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z',
  journal: 'M4 4h12l4 4v12a2 2 0 0 1-2 2H4zM8 12h8M8 16h5',
  album: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3M21 15l-5-5L5 21',
  slideshow: 'M2 4h20v13H2zM8 21h8M12 17v4M10 8l5 2.5-5 2.5z',
  vlog: 'M23 7l-7 5 7 5zM1 5h15v14H1z',
  plus: 'M12 5v14M5 12h14',
  trash: 'M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14',
  edit: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  close: 'M18 6 6 18M6 6l12 12',
  back: 'M15 18l-6-6 6-6',
  forward: 'M9 18l6-6-6-6',
  menu: 'M4 6h16M4 12h16M4 18h16',
  wallet: 'M19 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-3M3 7h16a2 2 0 0 1 2 2v3h-5a2 2 0 0 0 0 4h5M16 14h.01',
  movie: 'M4 4h16v16H4zM4 9h16M9 4v5M15 4v5M10 13l4 2.5-4 2.5z',
  sparkle: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z',
  plane: 'M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 16v-4M12 8h.01',
  globe: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20',
  play: 'M6 4l14 8-14 8z',
  pause: 'M6 4h4v16H6zM14 4h4v16h-4z',
  heart: 'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8z',
  upload: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  map: 'M12 22s-7-6.5-7-12a7 7 0 0 1 14 0c0 5.5-7 12-7 12zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5',
  check: 'M20 6 9 17l-5-5',
  up: 'M18 15l-6-6-6 6',
  down: 'M6 9l6 6 6-6',
  music: 'M9 18V5l12-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM21 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  expand: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7',
  // 作品（カチンコ）
  works: 'M4 11h16v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM4 11l-.9-3.4a1 1 0 0 1 .7-1.2l13.5-3.6a1 1 0 0 1 1.2.7L19.4 7zM8.5 6.1l2.4 3.4M13.8 4.7l2.4 3.4',
  // 予定・支出のカテゴリ
  camera: 'M3 8a2 2 0 0 1 2-2h2l2-3h6l2 3h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8',
  food: 'M4 2v6a3 3 0 0 0 6 0V2M7 2v20M17 22V2c-2.5 1.5-3.5 4.5-3.5 8v4H17',
  train: 'M6 3h12a2 2 0 0 1 2 2v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V5a2 2 0 0 1 2-2zM4 11h16M8 15h.01M16 15h.01M7 21l2-3M17 21l-2-3',
  external: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  bed: 'M2 20V5M2 16h20v4M22 16v-4a3 3 0 0 0-3-3h-8v7M6.5 12.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3',
  bag: 'M5 7h14l-1 14H6zM9 10V6a3 3 0 0 1 6 0v4',
  tag: 'M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8zM7.5 7.5h.01',
  // 状態・操作
  warning: 'M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zM9 12l2 2 4-4',
  copy: 'M9 9h11v11H9zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2',
  share: 'M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8M16 6l-4-4-4 4M12 2v13',
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  suitcase: 'M5 8h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM9 8V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V8M4 13h16',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
  moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
};
export function icon(name, size = 18) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size); svg.setAttribute('height', size);
  svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.7'); svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round');
  svg.classList.add('icon');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', ICONS[name] || '');
  svg.append(p);
  return svg;
}

/** 一時通知 */
export function toast(msg, ms = 2400) {
  let wrap = document.querySelector('.toasts');
  if (!wrap) { wrap = h('div.toasts'); document.body.append(wrap); }
  const t = h('div.toast', msg);
  wrap.append(t);
  setTimeout(() => t.classList.add('out'), ms);
  setTimeout(() => t.remove(), ms + 300);
}

/**
 * モーダル。content は Node。actions: [{label, primary, danger, onClick(close) => (false で閉じない)}]
 * 戻り値: { el, close }
 */
export function modal({ title, content, actions = [], wide = false, onClose } = {}) {
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); onClose?.(); };
  const onKey = (e) => {
    if (e.key !== 'Escape') return;
    const all = document.querySelectorAll('.overlay');
    if (all[all.length - 1] === overlay) { e.stopImmediatePropagation(); close(); } // 一番上のモーダルだけ閉じる
  };
  const box = h('div.modal' + (wide ? '.wide' : ''),
    h('div.modal-head', h('h3', title || ''), h('button.icon-btn', { onclick: close, 'aria-label': tr('閉じる') }, icon('close'))),
    h('div.modal-body', content),
    actions.length ? h('div.modal-foot', actions.map((a) => h('button.btn' + (a.primary ? '.primary' : '') + (a.danger ? '.danger' : ''), {
      onclick: async () => { const r = await a.onClick?.(close); if (r !== false) close(); },
    }, a.label))) : null,
  );
  const overlay = h('div.overlay', { onmousedown: (e) => { if (e.target === overlay) close(); } }, box);
  document.body.append(overlay);
  document.addEventListener('keydown', onKey);
  setTimeout(() => box.querySelector('input,textarea,select')?.focus(), 30);
  return { el: box, close };
}

export function confirmDialog(message, { okLabel = tr('削除'), danger = true } = {}) {
  return new Promise((resolve) => {
    let ok = false;
    modal({
      title: tr('確認'), content: h('p', message),
      actions: [
        { label: tr('キャンセル') },
        { label: okLabel, danger, primary: !danger, onClick: () => { ok = true; } },
      ],
      onClose: () => resolve(ok),
    });
  });
}

/** フォーム行: field('タイトル', inputEl) */
export function field(label, control, hint) {
  return h('label.field', h('span.field-label', label), control, hint ? h('small.hint', hint) : null);
}

/** form 内の [name] 要素から値をオブジェクト化 */
export function formData(root) {
  const o = {};
  root.querySelectorAll('[name]').forEach((el) => {
    o[el.name] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? (el.value === '' ? null : Number(el.value)) : el.value;
  });
  return o;
}

/** 空状態表示 */
export function empty(iconName, title, text, action) {
  return h('div.empty', icon(iconName, 40), h('h3', title), text ? h('p', text) : null, action || null);
}

/** ファイル選択ダイアログを開いて File[] を返す */
export function pickFiles({ accept = 'image/*,video/*', multiple = true } = {}) {
  return new Promise((resolve) => {
    const inp = h('input', { type: 'file', accept, multiple });
    inp.onchange = () => resolve([...inp.files]);
    inp.click();
  });
}

// ---- 日付（表示言語に合わせる: i18n.js の locale） ----
const toDate = (d) => (typeof d === 'string' && d.length === 10 ? new Date(d + 'T00:00:00') : new Date(d));
const DF = {
  short: new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric', weekday: 'short' }),
  long: new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric', weekday: 'short' }),
  ymd: new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'numeric', day: 'numeric' }),
  md: new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric' }),
};
/** 曜日の短い表記（日曜始まり）。日本語なら ['日','月',…] */
export const WEEK = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(new Date(2024, 0, 7 + i)));
/**
 * 日付の表示。'YYYY-MM-DD' / ISO / Date を受け付ける
 *   short（既定）: 12/2(火) ・ Tue, 12/2   long: 12月2日(火) ・ Tue, December 2
 *   ymd: 2026/12/2 ・ 12/2/2026            md: 12/2
 */
export function fmtDate(d, style = 'short') {
  if (!d) return '';
  const dt = toDate(d);
  return isNaN(dt) ? '' : (DF[style] || DF.short).format(dt);
}
export function fmtDateTime(d) {
  const dt = new Date(d);
  return `${fmtDate(dt)} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
}
/** Date -> 'YYYY-MM-DD'（ローカル時刻） */
export function ymd(d = new Date()) {
  const dt = new Date(d);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}
/** startDate〜endDate の 'YYYY-MM-DD' 配列 */
export function tripDays(trip) {
  if (!trip?.startDate) return [];
  const out = [];
  const end = new Date((trip.endDate || trip.startDate) + 'T00:00:00');
  for (let d = new Date(trip.startDate + 'T00:00:00'); d <= end && out.length < 60; d.setDate(d.getDate() + 1)) out.push(ymd(d));
  return out;
}
export function yen(n) { return n == null || n === '' ? '' : '¥' + Number(n).toLocaleString(locale); }
export function fmtDuration(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}
