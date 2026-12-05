// アルバム（すべての旅の写真）と、観光地ごとの写真詳細
//   #/album                       … すべての旅の写真（場所から見る・日付ごとのグリッド）
//   #/place/:tripId/:name[/:mid]  … 場所ごとの写真詳細（大きな写真・撮影日時・ひとことメモ・同じ場所の写真）
import { db, mediaURL } from '../db.js';
import { t } from '../i18n.js';
import { h, icon, empty, fmtDate, ymd } from '../ui.js';

const hm = (iso) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const byTime = (a, b) => (a.takenAt || a.createdAt || '').localeCompare(b.takenAt || b.createdAt || '');

/**
 * 写真を「場所」にまとめる。新しいデータは持たず、次の順で場所を決める:
 *   1) その写真を添えた旅の記録の「場所」
 *   2) 撮影した日の予定のうち、撮影時刻の直前に始まった予定の「場所」
 * 返り値: { placeOf: Map(mediaId → 場所名), places: [{ name, at, media:[], memo }]（時刻順） }
 */
export function buildPlaces({ plans = [], entries = [], media = [] }) {
  const placeOf = new Map();
  const memoOf = new Map();
  for (const e of entries) {
    const name = (e.place || '').trim();
    if (!name) continue;
    if (e.text && !memoOf.has(name)) memoOf.set(name, e.text);
    for (const id of e.mediaIds || []) placeOf.set(id, name);
  }
  const plansByDate = new Map();
  for (const p of plans) {
    if (!(p.place || '').trim() || !p.date) continue;
    if (!plansByDate.has(p.date)) plansByDate.set(p.date, []);
    plansByDate.get(p.date).push(p);
  }
  for (const list of plansByDate.values()) list.sort((a, b) => (a.time || '99').localeCompare(b.time || '99'));
  for (const m of media) {
    if (placeOf.has(m.id) || !m.takenAt) continue;
    const list = plansByDate.get(ymd(m.takenAt));
    if (!list) continue;
    const at = hm(m.takenAt);
    const hit = list.filter((p) => p.time && p.time <= at).at(-1);
    if (hit) placeOf.set(m.id, hit.place.trim());
  }
  const map = new Map();
  for (const m of [...media].sort(byTime)) {
    const name = placeOf.get(m.id);
    if (!name) continue;
    if (!map.has(name)) map.set(name, { name, at: m.takenAt || m.createdAt, media: [], memo: memoOf.get(name) || '' });
    map.get(name).media.push(m);
  }
  for (const p of map.values()) if (!p.memo) p.memo = p.media.find((m) => m.caption)?.caption || '';
  return { placeOf, places: [...map.values()].sort((a, b) => (a.at || '').localeCompare(b.at || '')) };
}

export const placeHash = (tripId, name, mediaId) => `#/place/${tripId}/${encodeURIComponent(name)}${mediaId ? '/' + mediaId : ''}`;

/** 写真のマス（動画には再生マーク） */
function thumb(m, href) {
  return h('a.gl-thumb', { href, style: { backgroundImage: `url(${mediaURL(m, 'thumb')})` }, 'aria-label': m.caption || m.name || t('写真@@種類') },
    m.type === 'video' ? h('span.gl-play', icon('play', 14)) : null,
    m.favorite ? h('span.gl-fav', icon('heart', 12)) : null);
}

// ---------------- アルバム（すべての旅） ----------------
export async function renderAlbum(app, { bar }) {
  const [trips, media, plans, entries] = await Promise.all(['trips', 'media', 'plans', 'entries'].map((s) => db.getAll(s)));
  trips.sort((a, b) => (b.startDate || '').localeCompare(a.startDate || ''));
  const root = h('main.page.gl-album');
  app.append(bar(), root);

  root.append(h('div.gl-head',
    h('div', h('h1', t('写真アルバム')), h('p.muted', t('旅の思い出を、写真とともに。'))),
    h('span.gl-count.muted', t('写真・動画 {n} 件', { n: media.length }))));
  if (!media.length) {
    root.append(empty('album', t('まだ写真がありません'), t('旅のアルバムや旅の記録から写真を追加すると、ここに集まります。'),
      h('a.btn.primary', { href: '#/trips' }, icon('suitcase', 16), t('旅の一覧へ'))));
    return;
  }

  // 旅ごとの場所
  const perTrip = new Map(trips.map((tr) => [tr.id, buildPlaces({
    plans: plans.filter((p) => p.tripId === tr.id), entries: entries.filter((e) => e.tripId === tr.id), media: media.filter((m) => m.tripId === tr.id),
  })]));

  const FILTERS = [['all', t('すべて'), 'album'], ['image', t('写真@@種類'), 'camera'], ['video', t('動画@@種類'), 'movie'], ['fav', t('お気に入り'), 'heart']];
  let filter = 'all';
  const tabs = h('div.gl-filters', { role: 'tablist' });
  const body = h('div.gl-body');
  const drawTabs = () => tabs.replaceChildren(...FILTERS.map(([k, label, ic]) => h('button.gl-filter' + (k === filter ? '.active' : ''),
    { role: 'tab', 'aria-selected': String(k === filter), onclick: () => { filter = k; drawTabs(); draw(); } }, icon(ic, 16), label)));

  const placesRow = (() => {
    const cards = [];
    for (const tr of trips) for (const p of perTrip.get(tr.id).places) cards.push(h('a.gl-place', { href: placeHash(tr.id, p.name) },
      h('span.gl-place-img', { style: { backgroundImage: `url(${mediaURL(p.media[0], 'thumb')})` } }),
      h('strong', p.name), h('small.muted', t('{title} · {n}枚', { title: tr.title, n: p.media.length }))));
    return cards.length ? h('section.gl-places', h('div.gl-sec-head', h('span.eyebrow', 'Places'), h('h2', t('場所から見る'))), // i18n-ok（英字の飾り見出し）
      h('div.gl-place-row', cards.slice(0, 24))) : null;
  })();

  const draw = () => {
    const keep = (m) => filter === 'all' || (filter === 'fav' ? m.favorite : m.type === filter);
    const blocks = [];
    for (const tr of trips) {
      const list = media.filter((m) => m.tripId === tr.id && keep(m)).sort(byTime);
      if (!list.length) continue;
      const { placeOf } = perTrip.get(tr.id);
      const days = new Map();
      for (const m of list) { const d = m.takenAt ? ymd(m.takenAt) : ''; if (!days.has(d)) days.set(d, []); days.get(d).push(m); }
      blocks.push(h('section.gl-trip',
        h('div.gl-trip-head', h('h2', tr.title), h('a.gl-more', { href: `#/trip/${tr.id}/album` }, t('旅のアルバム'), icon('forward', 14))),
        [...days].map(([d, ms]) => h('div.gl-day',
          h('div.gl-day-head', icon('plan', 16), h('span', d ? fmtDate(d, 'long') : t('日付なし')), h('span.gl-rule')),
          h('div.gl-grid', ms.map((m) => thumb(m, placeOf.has(m.id) ? placeHash(tr.id, placeOf.get(m.id), m.id) : `#/trip/${tr.id}/album`))))),
      ));
    }
    body.replaceChildren(...(blocks.length ? blocks : [h('p.muted.gl-none', t('該当する写真がありません'))]));
  };
  drawTabs(); draw();
  root.append(placesRow, tabs, body);
}

// ---------------- 場所ごとの写真詳細 ----------------
export async function renderPlace(app, { bar, tripId, name, mediaId }) {
  const trip = await db.get('trips', tripId);
  const [plans, entries, media] = await Promise.all(['plans', 'entries', 'media'].map((s) => db.byTrip(s, tripId)));
  const place = trip && buildPlaces({ plans, entries, media }).places.find((p) => p.name === name);
  const root = h('main.page.gl-detail');
  app.append(bar({ back: '#/album' }), root);
  if (!place) {
    root.append(empty('camera', t('この場所の写真はまだありません'), t('旅の記録に場所を入れて写真を添えると、ここにまとまります。'),
      h('a.btn', { href: '#/album' }, t('アルバムへ'))));
    return;
  }
  let cur = place.media.find((m) => m.id === mediaId) || place.media[0];
  const hero = h('div.gl-hero');
  const when = h('span');
  const strip = h('div.gl-strip');
  const show = (m) => {
    cur = m;
    hero.replaceChildren(m.type === 'video'
      ? h('video', { src: mediaURL(m, 'full'), poster: mediaURL(m, 'thumb'), controls: true, playsInline: true, preload: 'metadata' })
      : h('img', { src: mediaURL(m, 'full'), alt: m.caption || name }));
    when.textContent = m.takenAt ? `${fmtDate(m.takenAt, 'long')} ${hm(m.takenAt)}` : '';
    strip.querySelectorAll('.gl-strip-item').forEach((b) => b.classList.toggle('active', b.dataset.id === m.id));
    history.replaceState(null, '', placeHash(tripId, name, m.id));
  };
  strip.append(...place.media.map((m) => h('button.gl-strip-item', {
    type: 'button', 'data-id': m.id, style: { backgroundImage: `url(${mediaURL(m, 'thumb')})` }, 'aria-label': m.caption || t('写真@@種類'), onclick: () => show(m),
  }, m.type === 'video' ? h('span.gl-play', icon('play', 12)) : null)));

  root.append(hero,
    h('div.gl-info',
      h('span.eyebrow', trip.title),
      h('h1', name),
      h('p.gl-when', icon('clock', 16), when),
      place.memo ? h('div.gl-memo', h('div.gl-memo-head', icon('edit', 16), h('strong', t('ひとことメモ'))), h('p', place.memo)) : null,
      place.media.length > 1 ? h('div', h('p.gl-strip-label', t('この場所の写真 {n} 枚', { n: place.media.length })), strip) : null,
      h('div.gl-links',
        h('a.btn', { href: `#/trip/${tripId}/journal` }, icon('journal', 16), t('旅の記録を見る')),
        h('a.btn', { href: `#/trip/${tripId}/album` }, icon('album', 16), t('旅のアルバム'))),
    ));
  show(cur);
}
