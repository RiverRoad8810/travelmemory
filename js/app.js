// アプリ本体: ルーティング・旅行一覧・旅行シェル（タブ）
import { db, mediaURL } from './db.js';
import { createSampleTrip } from './sample.js';
import { exportTrips, readBackup, restoreBackup, saveFile, backupName } from './backup.js';
import renderAbout from './about.js';
import { registerSW, isPreviewBuild } from './pwa.js';
import { initNative, isNative } from './native.js';
import { h, icon, modal, field, formData, confirmDialog, toast, empty, fmtDate, tripDays, ymd, pickFiles } from './ui.js';

import planner from './views/planner.js';
import money, { totalJPY } from './views/money.js';
import journal from './views/journal.js';
import album from './views/album.js';
import slideshow from './views/slideshow.js';
import vlog from './views/vlog.js';

/**
 * ビューモジュールの契約:
 *   export default {
 *     id: 'plan', title: '計画', icon: 'plan',
 *     async render(root, ctx) { ...; return cleanupFn? }
 *   }
 * ctx = { trip, tripId, sub, navigate(hash), refreshTrip() }
 *   sub: URL の 4 番目のセグメント (#/trip/:id/:tab/:sub)。ビュー内サブ画面に利用可
 */
const VIEWS = [planner, money, journal, album, slideshow, vlog];

const app = document.getElementById('app');
let cleanup = null;

export function navigate(hash) { location.hash = hash; }

async function route() {
  if (typeof cleanup === 'function') { try { cleanup(); } catch (e) { console.error(e); } }
  cleanup = null;
  document.querySelectorAll('.overlay').forEach((o) => o.remove()); // 開きっぱなしのモーダルを片付け
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  document.body.classList.toggle('in-trip', parts[0] === 'trip'); // スマホでは下部タブ分の余白を取る
  app.replaceChildren();
  window.scrollTo(0, 0);
  try {
    if (parts[0] === 'trip' && parts[1]) await renderTrip(parts[1], parts[2] || 'plan', parts[3]);
    else if (parts[0] === 'about') await renderAbout(app);
    else await renderHome();
  } catch (e) {
    console.error(e);
    app.append(h('div.page', h('p.error', 'エラーが発生しました: ' + e.message)));
  }
}

// ---------------- 旅行一覧 ----------------
async function addSample() {
  app.replaceChildren(h('main.page', h('div.empty', h('h3', 'サンプルの旅を準備しています…'))));
  const t = await createSampleTrip();
  toast('サンプルの旅を追加しました');
  return t;
}

/** 初回起動時だけサンプルを自動作成（削除後は再作成しない） */
async function maybeSeed() {
  let seeded = false;
  try { seeded = localStorage.getItem('tm-seeded') === '1'; } catch { /* storage 不可 */ }
  if (seeded) return;
  try { localStorage.setItem('tm-seeded', '1'); } catch { /* noop */ }
  if ((await db.getAll('trips')).length === 0) await addSample();
}

async function renderHome() {
  await maybeSeed();
  app.replaceChildren();
  const trips = (await db.getAll('trips')).sort((a, b) => (b.startDate || '').localeCompare(a.startDate || ''));
  const allMedia = trips.length ? await db.getAll('media') : [];
  const coverOf = (t) => allMedia.find((m) => m.id === t.coverMediaId) || allMedia.find((m) => m.tripId === t.id && m.type === 'image');
  const today = ymd();

  const header = h('header.topbar',
    h('div.brand', h('span.logo', icon('plane', 18)), h('span', h('span.b1', 'Travel'), h('span.b2', 'Memory'))),
    h('button.btn.primary', { onclick: () => editTrip() }, icon('plus'), '旅をつくる'),
    h('button.icon-btn', { onclick: openMenu, 'aria-label': 'メニュー', title: 'メニュー' }, icon('menu')),
  );

  const daysUntil = (d) => Math.round((new Date(d + 'T00:00:00') - new Date(today + 'T00:00:00')) / 864e5);
  const phase = (t) => !t.startDate ? 'draft' : today < t.startDate ? 'upcoming' : today <= (t.endDate || t.startDate) ? 'ongoing' : 'past';
  const PHASE = { draft: ['日程未定', ''], upcoming: ['計画中', 'sky'], ongoing: ['旅行中', 'accent'], past: ['思い出', 'sun'] };

  const grid = h('div.trip-grid', trips.map((t) => {
    const cover = coverOf(t);
    const p = phase(t);
    return h('a.trip-card', { href: `#/trip/${t.id}/plan` },
      h('div.trip-cover', cover ? { style: { backgroundImage: `url(${mediaURL(cover, 'thumb')})` } } : { class: 'placeholder' },
        p === 'upcoming' ? h('span.badge', `あと${daysUntil(t.startDate)}日`) : null),
      h('div.trip-info',
        h('div',
          h('h3', t.title),
          h('p.muted', [t.destination, t.startDate ? `${fmtDate(t.startDate)} – ${fmtDate(t.endDate || t.startDate)}` : ''].filter(Boolean).join(' · ')),
        ),
        h('span.chip' + (PHASE[p][1] ? '.' + PHASE[p][1] : ''), PHASE[p][0]),
      ),
    );
  }));

  app.append(header, h('main.page', await heroFor(trips, phase, daysUntil),
    trips.length ? grid : empty('map', 'まだ旅がありません', '最初の旅を作って、計画を立てましょう。',
      h('div.toolbar', { style: { justifyContent: 'center' } },
        h('button.btn.primary', { onclick: () => editTrip() }, icon('plus'), '新しい旅'),
        h('button.btn', { onclick: async () => { await addSample(); route(); } }, 'サンプルの旅を見る'))),
  ));
}

/** ホームの見出し: 旅行中 → 「いまは〜の途中」、次の旅あり → カウントダウン＋数字タイル、それ以外 → キャッチコピー */
async function heroFor(trips, phase, daysUntil) {
  const card = await welcomeBackCard(trips, phase, daysUntil);
  const hero = await heroMain(trips, phase, daysUntil);
  return card ? h('div', card, hero) : hero;
}

/** 旅が終わって30日以内、まだ思い出ムービー（auto）を作っていなければ「おかえり」カードを出す */
async function welcomeBackCard(trips, phase, daysUntil) {
  const recent = trips
    .filter((t) => phase(t) === 'past' && -daysUntil(t.endDate || t.startDate) <= 30)
    .sort((a, b) => (b.endDate || '').localeCompare(a.endDate || ''))[0];
  if (!recent) return null;
  const vlogs = await db.byTrip('vlogs', recent.id);
  if (vlogs.some((v) => v.auto)) return null;
  return h('a.welcome-card', { href: `#/trip/${recent.id}/vlog/auto` },
    h('span.welcome-icon', icon('sparkle', 26)),
    h('span.welcome-text', h('strong', 'おかえりなさい！'), h('span', `「${recent.title}」の思い出ムービーを作ろう`)),
    h('span.btn.primary.small', icon('movie', 14), 'つくる'),
  );
}

async function heroMain(trips, phase, daysUntil) {
  const ongoing = trips.find((t) => phase(t) === 'ongoing');
  const next = trips.filter((t) => phase(t) === 'upcoming').sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
  const focus = ongoing || next;
  if (!focus) {
    return h('div.hero', h('h1', '旅のすべてを、ひとつに。'), h('p.muted', '計画 → 旅の記録 → アルバム → スライドショー → Vlog'));
  }
  const [plans, media, expenses] = await Promise.all([db.byTrip('plans', focus.id), db.byTrip('media', focus.id), db.byTrip('expenses', focus.id)]);
  // 予算タイル: 実際の支出があればそれを、まだなければ計画の費用を使う
  const spent = expenses.length
    ? totalJPY(expenses, focus.currencies || [])
    : plans.reduce((s, p) => s + (Number(p.cost) || 0), 0);
  const budget = Number(focus.budget) || 0;
  const title = ongoing
    ? h('h1', 'いまは旅の途中！')
    : h('h1', 'つぎの旅まで', h('span.count', String(daysUntil(focus.startDate))), '日！');
  return h('div.hero',
    title,
    h('p.muted', ongoing ? `${focus.title}（${tripDays(focus).indexOf(ymd()) + 1}日目）` : `${focus.title} · ${fmtDate(focus.startDate)} 出発`),
    h('a.hero-stats', { href: `#/trip/${focus.id}/${ongoing ? 'journal' : 'plan'}`, 'aria-label': `${focus.title} を開く` },
      h('div.stat.coral', '予定', h('b', String(plans.length))),
      h('div.stat.sky', '写真', h('b', String(media.length))),
      h('div.stat.sun', '予算', h('b', budget ? `${Math.round((spent / budget) * 100)}%` : '—')),
    ),
  );
}

// ---------------- メニュー / バックアップ ----------------
function openMenu() {
  const item = (ic, label, desc, fn) => h('button.menu-item', { onclick: () => { m.close(); fn(); } },
    icon(ic, 20), h('span', h('strong', label), h('small.muted', desc)));
  const m = modal({
    title: 'メニュー',
    content: h('div.menu-list',
      item('download', 'すべてバックアップ', '旅・写真・動画を 1 つのファイルに保存', () => backupTrips()),
      item('upload', 'バックアップから復元', '.tmbackup ファイルを読み込む', restoreFromFile),
      item('info', 'このアプリについて', '使い方・プライバシー・利用規約・保存容量', () => navigate('#/about')),
    ),
  });
}

export async function backupTrips(trip) {
  if (isPreviewBuild()) { toast('この表示ではファイルを保存できません。公開版のアプリで使えます', 4000); return; }
  const trips = trip ? [trip] : await db.getAll('trips');
  if (!trips.length) { toast('バックアップする旅がありません'); return; }
  toast('バックアップを作成しています…');
  const blob = await exportTrips(trip ? [trip.id] : null);
  saveFile(blob, backupName(trip ? trip.title : 'all'));
  toast(`${trips.length}件の旅を書き出しました（${(blob.size / 1048576).toFixed(1)} MB）`);
}

async function restoreFromFile() {
  const [file] = await pickFiles({ accept: '.tmbackup,application/octet-stream', multiple: false });
  if (!file) return;
  let backup;
  try { backup = await readBackup(file); } catch (e) { toast(e.message, 4000); return; }
  const existing = new Set((await db.getAll('trips')).map((t) => t.id));
  const trips = backup.data.trips;
  const overwrite = trips.filter((t) => existing.has(t.id));
  modal({
    title: 'バックアップから復元',
    content: h('div.form',
      h('p.muted', `${fmtDate(backup.exportedAt)} に作成されたバックアップ・写真と動画 ${backup.data.media.length} 件`),
      h('ul.restore-list', trips.map((t) => h('li', h('strong', t.title), existing.has(t.id) ? h('span.chip', '上書き') : h('span.chip.accent', '新規')))),
      overwrite.length ? h('p.error', `${overwrite.length}件の旅は、この端末のデータをバックアップの内容で置き換えます。`) : null,
    ),
    actions: [
      { label: 'キャンセル' },
      {
        label: '復元する', primary: true, onClick: async () => {
          toast('復元しています…');
          const n = await restoreBackup(backup);
          toast(`${n}件の旅を復元しました`); route();
        },
      },
    ],
  });
}

/** 旅行の作成/編集モーダル */
export function editTrip(trip) {
  const t = trip || {};
  const form = h('div.form',
    field('タイトル', h('input', { name: 'title', value: t.title || '', placeholder: '例: 京都 紅葉旅' })),
    field('行き先', h('input', { name: 'destination', value: t.destination || '', placeholder: '例: 京都' })),
    h('div.row',
      field('出発日', h('input', { type: 'date', name: 'startDate', value: t.startDate || '' })),
      field('帰着日', h('input', { type: 'date', name: 'endDate', value: t.endDate || '' })),
    ),
    field('予算（円）', h('input', { type: 'number', name: 'budget', value: t.budget ?? '', min: 0, step: 1000 })),
    field('メモ', h('textarea', { name: 'notes', rows: 3, value: t.notes || '' })),
    trip ? h('button.btn.small', { type: 'button', style: { alignSelf: 'flex-start' }, onclick: () => backupTrips(trip) },
      icon('download', 14), 'この旅をバックアップ') : null,
  );
  const actions = [];
  if (trip) actions.push({
    label: '削除', danger: true, onClick: async (close) => {
      if (!(await confirmDialog(`「${trip.title}」と、その写真・記録をすべて削除します。元に戻せません。`))) return false;
      await db.deleteTrip(trip.id); close(); toast('削除しました'); navigate('#/'); route();
    },
  });
  actions.push({ label: 'キャンセル' }, {
    label: trip ? '保存' : '作成', primary: true, onClick: async () => {
      const d = formData(form);
      if (!d.title.trim()) { toast('タイトルを入力してください'); return false; }
      if (d.endDate && d.startDate && d.endDate < d.startDate) { toast('帰着日は出発日以降にしてください'); return false; }
      const saved = await db.put('trips', { ...t, ...d, title: d.title.trim(), createdAt: t.createdAt || new Date().toISOString() });
      if (trip) route(); else navigate(`#/trip/${saved.id}/plan`);
    },
  });
  modal({ title: trip ? '旅の設定' : '新しい旅', content: form, actions });
}

// ---------------- 旅行シェル ----------------
async function renderTrip(tripId, tab, sub) {
  const trip = await db.get('trips', tripId);
  if (!trip) { navigate('#/'); return; }
  const view = VIEWS.find((v) => v.id === tab) || VIEWS[0];
  const days = tripDays(trip);

  const header = h('header.topbar.trip-bar',
    h('a.icon-btn', { href: '#/', 'aria-label': '旅の一覧へ' }, icon('back')),
    h('div.trip-title',
      h('h2', trip.title),
      h('small.muted', [trip.destination, days.length ? `${fmtDate(days[0])} – ${fmtDate(days.at(-1))}（${days.length}日間）` : ''].filter(Boolean).join(' · ')),
    ),
    h('button.icon-btn', { onclick: () => editTrip(trip), 'aria-label': '旅の設定' }, icon('edit')),
  );
  const tabs = h('nav.tabs', VIEWS.map((v) =>
    h('a.tab' + (v === view ? '.active' : ''), { href: `#/trip/${tripId}/${v.id}` }, icon(v.icon), h('span', v.title))));

  const root = h('main.page.view-' + view.id);
  app.append(header, tabs, root);

  const ctx = {
    trip, tripId, sub, navigate,
    refreshTrip: async () => Object.assign(trip, await db.get('trips', tripId)),
  };
  cleanup = await view.render(root, ctx);
}

window.addEventListener('hashchange', route);
initNative();
route();
if (!isNative()) registerSW(); // アプリ版はファイルを同梱しているので Service Worker 不要
