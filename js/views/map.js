// 地図: 訪れた場所を、イラスト風のルート図で振り返る
//   #/map[/:tripId]
// 外部の地図サービスは使わない（通信なし・オフラインで動く）。位置は実際の地理ではなく、訪れた順に並べたイメージ。
import { db, mediaURL } from '../db.js';
import { t } from '../i18n.js';
import { h, icon, empty, fmtDate, ymd, tripDays } from '../ui.js';
import { buildPlaces, placeHash } from './gallery.js';

const SVG = 'http://www.w3.org/2000/svg';
const s = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...kids.filter(Boolean));
  return el;
};
/** 文字列から 0〜1 の決まった値（同じ場所は毎回同じ位置になる） */
const hash01 = (str) => { let x = 2166136261; for (const c of str) x = Math.imul(x ^ c.codePointAt(0), 16777619); return ((x >>> 0) % 1000) / 1000; };

/** 予定と記録から「訪れた順の場所」を作る（同じ場所が続くときはまとめる） */
function stopsOf(plans, entries) {
  const list = [
    ...plans.filter((p) => (p.place || '').trim() && p.date).map((p) => ({ name: p.place.trim(), date: p.date, time: p.time || '', category: p.category })),
    ...entries.filter((e) => (e.place || '').trim()).map((e) => { const d = new Date(e.datetime); return { name: e.place.trim(), date: ymd(d), time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }; }),
  ].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  const out = [];
  for (const st of list) {
    if (out.some((o) => o.name === st.name && o.date === st.date)) continue; // 同じ日の同じ場所は 1 つに
    out.push(st);
  }
  return out;
}

/** イラスト風のルート図（SVG） */
function routeMap(stops) {
  const n = stops.length;
  // 場所が多いときは縦に伸ばしてピンと名前が重ならないようにする
  const W = 340, H = Math.max(300, 92 + (n - 1) * 26);
  const pts = stops.map((st, i) => {
    const tt = n === 1 ? 0.5 : i / (n - 1);
    const j = hash01(st.name) - 0.5;
    return {
      x: Math.round(W / 2 + (W * 0.3) * Math.sin(tt * Math.PI * 1.7 + 0.6) + j * 36),
      y: Math.round(42 + (H - 92) * tt + j * 14),
    };
  });
  // なめらかな線（Catmull-Rom → ベジェ）
  let d = '';
  pts.forEach((p, i) => {
    if (!i) { d = `M${p.x} ${p.y}`; return; }
    const p0 = pts[i - 2] || pts[i - 1], p1 = pts[i - 1], p3 = pts[i + 1] || p;
    d += ` C${(p1.x + (p.x - p0.x) / 6).toFixed(1)} ${(p1.y + (p.y - p0.y) / 6).toFixed(1)} ${(p.x - (p3.x - p1.x) / 6).toFixed(1)} ${(p.y - (p3.y - p1.y) / 6).toFixed(1)} ${p.x} ${p.y}`;
  });
  const deco = s('g', { class: 'mp-deco' },
    // 川・公園・街区（飾り）
    s('path', { class: 'mp-river', d: `M-10 ${H * 0.18} C ${W * 0.3} ${H * 0.28}, ${W * 0.2} ${H * 0.62}, ${W * 0.55} ${H * 0.7} S ${W * 0.95} ${H * 0.86}, ${W + 10} ${H * 0.9}` }),
    s('ellipse', { class: 'mp-park', cx: W * 0.82, cy: H * 0.22, rx: 46, ry: 30 }),
    s('ellipse', { class: 'mp-park', cx: W * 0.14, cy: H * 0.8, rx: 38, ry: 26 }),
    ...[0.12, 0.34, 0.56, 0.78].map((f) => s('line', { class: 'mp-street', x1: 0, y1: H * f, x2: W, y2: H * f + 18 })),
    ...[0.2, 0.45, 0.7].map((f) => s('line', { class: 'mp-street', x1: W * f, y1: 0, x2: W * f - 24, y2: H })),
  );
  const pins = pts.map((p, i) => {
    const left = p.x > W * 0.62;
    return s('g', { class: 'mp-pin', transform: `translate(${p.x} ${p.y})` },
      s('path', { class: 'mp-pin-body', d: 'M0 0 C-3 -6 -10 -10 -10 -17 A10 10 0 1 1 10 -17 C10 -10 3 -6 0 0Z' }),
      s('text', { class: 'mp-pin-num', x: 0, y: -13.5, 'text-anchor': 'middle' }, String(i + 1)),
      s('text', { class: 'mp-pin-label', x: left ? -14 : 14, y: -12, 'text-anchor': left ? 'end' : 'start' }, stops[i].name.length > 12 ? stops[i].name.slice(0, 11) + '…' : stops[i].name),
    );
  });
  return s('svg', { class: 'mp-svg', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': t('訪れた場所のルート図') },
    s('rect', { class: 'mp-paper', x: 0, y: 0, width: W, height: H, rx: 14 }),
    deco,
    n > 1 ? s('path', { class: 'mp-route', d }) : null,
    s('g', {}, ...pins),
    s('g', { class: 'mp-compass', transform: `translate(${W - 26} ${H - 26})` },
      s('circle', { r: 13 }), s('path', { d: 'M0 -9 L4 0 L0 9 L-4 0Z' }), s('text', { x: 0, y: -15, 'text-anchor': 'middle' }, 'N')),
  );
}

export async function renderMap(app, { bar, sub }) {
  const trips = (await db.getAll('trips')).sort((a, b) => (b.startDate || '').localeCompare(a.startDate || ''));
  const root = h('main.page.mp-page');
  app.append(bar(), root);
  if (!trips.length) {
    root.append(empty('map', t('まだ旅がありません'), t('旅をつくって予定に場所を入れると、ここにルートが描かれます。'), h('a.btn.primary', { href: '#/trips' }, t('旅の一覧へ'))));
    return;
  }
  const today = ymd();
  const focus = trips.find((tr) => tr.id === sub)
    || trips.find((tr) => tr.startDate && tr.startDate <= today && today <= (tr.endDate || tr.startDate))
    || [...trips].filter((tr) => tr.startDate > today).sort((a, b) => a.startDate.localeCompare(b.startDate))[0]
    || trips[0];
  const [plans, entries, media] = await Promise.all(['plans', 'entries', 'media'].map((st) => db.byTrip(st, focus.id)));
  const stops = stopsOf(plans, entries);
  const { places } = buildPlaces({ plans, entries, media });
  const photoOf = (name) => places.find((p) => p.name === name);
  const days = tripDays(focus);
  let day = '';

  root.append(h('div.mp-head', h('span.eyebrow', 'Journey map'), h('h1', focus.title), h('p.muted', t('訪れた場所を地図で振り返る')))); // i18n-ok（英字の飾り見出し）
  if (trips.length > 1) root.append(h('div.mp-trips', trips.map((tr) => h('a.mp-chip' + (tr.id === focus.id ? '.active' : ''), { href: `#/map/${tr.id}` }, tr.title))));
  if (!stops.length) {
    root.append(empty('map', t('まだ場所がありません'), t('計画の予定や旅の記録に「場所」を入れると、訪れた順にルートが描かれます。'),
      h('a.btn.primary', { href: `#/trip/${focus.id}/plan` }, icon('plan', 16), t('計画をひらく'))));
    return;
  }
  const dayBar = h('div.mp-days');
  const mapBox = h('div.mp-map');
  const list = h('ol.mp-list');
  const draw = () => {
    const shown = day ? stops.filter((st) => st.date === day) : stops;
    dayBar.replaceChildren(
      h('button.mp-chip' + (day ? '' : '.active'), { type: 'button', onclick: () => { day = ''; draw(); } }, t('すべて')),
      ...days.filter((d) => stops.some((st) => st.date === d)).map((d) => h('button.mp-chip' + (day === d ? '.active' : ''), { type: 'button', onclick: () => { day = d; draw(); } },
        t('{n}日目', { n: days.indexOf(d) + 1 }))));
    mapBox.replaceChildren(routeMap(shown), h('p.mp-note', t('位置はイメージです（訪れた順に並べています）')));
    list.replaceChildren(...shown.map((st, i) => {
      const ph = photoOf(st.name);
      const inner = [
        h('span.mp-num', String(i + 1)),
        ph ? h('span.mp-img', { style: { backgroundImage: `url(${mediaURL(ph.media[0], 'thumb')})` } }) : h('span.mp-img.empty', icon('map', 18)),
        h('span.mp-name', h('strong', st.name), h('small.muted', [day ? '' : fmtDate(st.date), st.time].filter(Boolean).join(' '))),
        ph ? icon('forward', 16) : null,
      ];
      return h('li', ph ? h('a.mp-row', { href: placeHash(focus.id, st.name) }, inner) : h('div.mp-row', inner));
    }));
  };
  draw();
  root.append(dayBar, mapBox,
    h('section.mp-visited', h('div.mp-visited-head', h('h2', t('訪れた場所')), h('span.muted', icon('clock', 14), t('訪問順'))), list));
}
