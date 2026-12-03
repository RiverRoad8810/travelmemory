// アプリ本体: ルーティング・旅行一覧・旅行シェル（タブ）
import { db, mediaURL } from './db.js';
import { createSampleTrip } from './sample.js';
import { exportTrips, readBackup, restoreBackup, mergeBackup, saveFile, backupName } from './backup.js';
import renderAbout from './about.js';
import { registerSW, isPreviewBuild, isStandalone } from './pwa.js';
import { initNative, isNative, shareFile } from './native.js';
import { h, icon, modal, field, formData, confirmDialog, toast, empty, fmtDate, tripDays, ymd, pickFiles } from './ui.js';

import planner from './views/planner.js';
import money, { totalJPY } from './views/money.js';
import journal from './views/journal.js';
import album from './views/album.js';
import works from './views/works.js';
import book from './views/book.js';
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
const VIEWS = [planner, money, journal, album, works, book, slideshow, vlog];
/** 下のメニュー（5つ）。作品はスライドショー・Vlog の画面でも選択状態にする */
const NAV = [
  { id: 'plan', title: '計画', icon: 'plan' },
  { id: 'money', title: 'お金', icon: 'wallet' },
  { id: 'journal', title: '記録', icon: 'journal' },
  { id: 'album', title: 'アルバム', icon: 'album' },
  { id: 'works', title: '作品', icon: 'works', also: ['book', 'slideshow', 'vlog'] },
];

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

  if (trips.length) ensurePersist();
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
  const safety = await safetyCards(trips, phase, daysUntil); // データを守る注意（おかえりカードの下）
  const hero = await heroMain(trips, phase, daysUntil);
  return h('div', card, safety, hero);
}

/** 旅が終わって30日以内、まだ旅アルバムを作っていなければ「おかえり」カードを出す */
async function welcomeBackCard(trips, phase, daysUntil) {
  const recent = trips
    .filter((t) => phase(t) === 'past' && -daysUntil(t.endDate || t.startDate) <= 30)
    .sort((a, b) => (b.endDate || '').localeCompare(a.endDate || ''))[0];
  if (!recent) return null;
  if ((await db.byTrip('books', recent.id)).length) return null;
  if (!(await db.byTrip('media', recent.id)).length) return null;
  return h('a.welcome-card', { href: `#/trip/${recent.id}/book/new` },
    h('span.welcome-icon', icon('sparkle', 26)),
    h('span.welcome-text', h('strong', 'おかえりなさい！'), h('span', `「${recent.title}」の旅アルバムを作ろう`)),
    h('span.btn.primary.small', icon('album', 14), 'つくる'),
  );
}

async function heroMain(trips, phase, daysUntil) {
  const ongoing = trips.find((t) => phase(t) === 'ongoing');
  const next = trips.filter((t) => phase(t) === 'upcoming').sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
  const focus = ongoing || next;
  if (!focus) {
    return h('div.hero', h('h1', '旅のすべてを、ひとつに。'), h('p.muted', '計画 → お金 → 旅の記録 → アルバム → 思い出ムービー'));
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
  const todays = ongoing ? plans.filter((p) => p.date === ymd()).sort((a, b) => (a.time || '99').localeCompare(b.time || '99')) : [];
  const shiori = ongoing ? h('a.today-card', { href: `#/trip/${focus.id}/plan` },
    h('div.today-head', icon('plan', 18), h('strong', '今日のしおり'), h('span.muted', fmtDate(ymd()))),
    todays.length
      ? h('ul.today-list', todays.slice(0, 4).map((p) => h('li' + (p.done ? '.done' : ''), h('span.today-time', p.time || '—'), h('span', p.title))),
        todays.length > 4 ? h('li.muted', `ほか ${todays.length - 4} 件`) : null)
      : h('p.muted', '今日の予定はまだありません。計画に追加しましょう。'),
  ) : null;
  return h('div.hero',
    title,
    h('p.muted', ongoing ? `${focus.title}（${tripDays(focus).indexOf(ymd()) + 1}日目）` : `${focus.title} · ${fmtDate(focus.startDate)} 出発`),
    h('a.hero-stats', { href: `#/trip/${focus.id}/${ongoing ? 'journal' : 'plan'}`, 'aria-label': `${focus.title} を開く` },
      h('div.stat.coral', '予定', h('b', String(plans.length))),
      h('div.stat.sky', '写真', h('b', String(media.length))),
      h('div.stat.sun', '予算', h('b', budget ? `${Math.round((spent / budget) * 100)}%` : '—')),
    ),
    shiori,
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
      item('upload', 'ファイルから読み込む', 'バックアップや、同行者から届いた旅ファイル', restoreFromFile),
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
  const now = new Date().toISOString();
  for (const t of trips) await db.put('trips', { ...t, backedUpAt: now });
  toast(`${trips.length}件の旅を書き出しました（${(blob.size / 1048576).toFixed(1)} MB）`);
}

async function restoreFromFile() {
  const [file] = await pickFiles({ accept: '.tmbackup,application/octet-stream', multiple: false });
  if (!file) return;
  let backup;
  try { backup = await readBackup(file); } catch (e) { toast(e.message, 4000); return; }
  const existing = new Set((await db.getAll('trips')).map((t) => t.id));
  const trips = backup.data.trips;
  const same = trips.filter((t) => existing.has(t.id));
  const shared = backup.kind === 'share';
  const nMedia = backup.data.media?.length || 0;
  const doMerge = async () => {
    toast('読み込んでいます…');
    const r = await mergeBackup(backup);
    toast(r.merged ? `旅に合流しました（${r.added}件を追加）` : `${r.trips}件の旅を追加しました`, 3500);
    route();
  };
  const doReplace = async () => {
    toast('復元しています…');
    const n = await restoreBackup(backup);
    toast(`${n}件の旅を復元しました`); route();
  };
  modal({
    title: shared ? '旅ファイルを読み込む' : 'バックアップから復元',
    content: h('div.form',
      h('p.muted', shared ? `${fmtDate(backup.exportedAt)} に渡された旅ファイル（写真なし）` : `${fmtDate(backup.exportedAt)} に作成されたバックアップ・写真と動画 ${nMedia} 件`),
      h('ul.restore-list', trips.map((t) => h('li', h('strong', t.title), existing.has(t.id) ? h('span.chip.sky', 'この端末にもある') : h('span.chip.accent', '新規')))),
      same.length ? h('div.form',
        h('p', h('strong', '合流する'), '：この端末の内容はそのままに、足りない予定・支出・記録・メンバーを追加します（同行者と割り勘を合わせるときに）。'),
        h('p', h('strong', '置き換える'), '：この端末の旅をファイルの内容で置き換えます。', h('span.error', 'この端末だけにある内容は消えます。'))) : null,
    ),
    actions: same.length
      ? [{ label: 'キャンセル' }, { label: '置き換える', danger: true, onClick: async (close) => {
          if (!(await confirmDialog(`${same.length}件の旅を、ファイルの内容で置き換えます。この端末だけにある内容は消えます。`, { okLabel: '置き換える' }))) return false;
          close(); await doReplace();
        } }, { label: '合流する', primary: true, onClick: doMerge }]
      : [{ label: 'キャンセル' }, { label: shared ? '読み込む' : '復元する', primary: true, onClick: doMerge }],
  });
}

/** 旅を同行者に渡す: 写真なし（軽い）か写真ありの旅ファイルを作って共有シートで送る */
function shareTrip(trip) {
  if (isPreviewBuild()) { toast('この表示ではファイルを送れません。公開版のアプリで使えます', 4000); return; }
  let withMedia = false;
  const opt = (value, title, desc) => h('label.share-opt',
    h('input', { type: 'radio', name: 'share-media', checked: value === withMedia, onchange: () => { withMedia = value; } }),
    h('span', h('strong', title), h('small.muted', desc)));
  modal({
    title: '同行者に旅を渡す',
    content: h('div.form',
      h('p', '旅ファイルを LINE などで送ると、相手の TravelMemory で、ホーム右上の「メニュー → ファイルから読み込む」から読み込めます。'),
      h('div.share-opts',
        opt(false, '写真なし（おすすめ）', '予定・支出・記録・メンバー。軽いのでそのまま送れます'),
        opt(true, '写真・動画も入れる', 'ファイルが大きくなります'),
      ),
      h('p.hint', 'お互いに送り合って「合流する」を選ぶと、支出をまとめて割り勘できます。'),
    ),
    actions: [{ label: 'キャンセル' }, {
      label: '送る', primary: true, onClick: async () => {
        toast('旅ファイルを作っています…');
        const blob = await exportTrips([trip.id], { media: withMedia });
        const name = backupName(trip.title).replace('.tmbackup', withMedia ? '.tmbackup' : '-share.tmbackup');
        const r = await shareFile(blob, name, { title: `旅ファイル「${trip.title}」`, text: `「${trip.title}」の旅ファイルです。TravelMemory で、ホーム右上の「メニュー → ファイルから読み込む」から読み込めます。` });
        if (r === 'saved') toast(`ファイルを保存しました（${(blob.size / 1048576).toFixed(1)} MB）。LINE などで送ってください`, 4500);
      },
    }],
  });
}

/** 旅行の作成/編集モーダル。新規は「行き先と日付だけ」で作れる（タイトル・予算・メモは「詳しく」に畳む） */
export function editTrip(trip) {
  const t = trip || {};
  const titleInput = h('input', { name: 'title', value: t.title || '', placeholder: '例: 京都 紅葉旅' });
  const destInput = h('input', { name: 'destination', value: t.destination || '', placeholder: '例: 京都' });
  if (!trip) destInput.addEventListener('input', () => { titleInput.placeholder = destInput.value.trim() ? `${destInput.value.trim()}の旅` : '例: 京都 紅葉旅'; });
  const details = [
    field('タイトル', titleInput, trip ? null : '空欄なら「行き先の旅」になります'),
    field('予算（円）', h('input', { type: 'number', name: 'budget', value: t.budget ?? '', min: 0, step: 1000 })),
    field('メモ', h('textarea', { name: 'notes', rows: 3, value: t.notes || '' })),
  ];
  const form = h('div.form',
    field('行き先', destInput),
    h('div.row',
      field('出発日', h('input', { type: 'date', name: 'startDate', value: t.startDate || '' })),
      field('帰着日', h('input', { type: 'date', name: 'endDate', value: t.endDate || '' })),
    ),
    trip ? details : h('details.trip-more', h('summary', 'タイトル・予算・メモ（あとからでもOK）'), h('div.form', details)),
    trip ? h('div.toolbar',
      h('button.btn.small', { type: 'button', onclick: () => shareTrip(trip) }, icon('share', 14), '同行者に渡す'),
      h('button.btn.small', { type: 'button', onclick: () => backupTrips(trip) }, icon('download', 14), 'この旅をバックアップ')) : null,
  );
  const actions = [];
  if (trip) actions.push({
    label: '削除', danger: true, onClick: async (close) => {
      if (!(await confirmDialog(`「${trip.title}」と、その写真・記録をすべて削除します。元に戻せません。`))) return false;
      await db.deleteTrip(trip.id); close(); toast('削除しました'); navigate('#/'); route();
    },
  });
  actions.push({ label: 'キャンセル' }, {
    label: trip ? '保存' : '旅をつくる', primary: true, onClick: async () => {
      const d = formData(form);
      const title = d.title.trim() || (d.destination.trim() ? `${d.destination.trim()}の旅` : '');
      if (!title) { toast('行き先を入力してください'); return false; }
      if (d.endDate && d.startDate && d.endDate < d.startDate) { toast('帰着日は出発日以降にしてください'); return false; }
      if (d.startDate && !d.endDate) d.endDate = d.startDate;
      const saved = await db.put('trips', { ...t, ...d, title, destination: d.destination.trim(), createdAt: t.createdAt || new Date().toISOString() });
      if (trip) route(); else { navigate(`#/trip/${saved.id}/plan`); toast('旅をつくりました。まずは予定を入れてみましょう'); }
    },
  });
  modal({ title: trip ? '旅の設定' : '新しい旅', content: form, actions });
}

// ---------------- データを守る ----------------
const isIOS = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const snoozed = (key) => { try { return Number(localStorage.getItem(key) || 0) > Date.now(); } catch { return false; } };
const snooze = (key, days) => { try { localStorage.setItem(key, String(Date.now() + days * 864e5)); } catch { /* noop */ } };

/** データの保護をブラウザに申請（1 回の起動で 1 度だけ） */
let persistAsked = false;
function ensurePersist() {
  if (persistAsked || isNative() || isPreviewBuild()) return;
  persistAsked = true;
  navigator.storage?.persisted?.().then((p) => { if (!p) return navigator.storage.persist(); }).catch(() => {});
}

/** ホーム上部の注意カード: iPhone の Safari 案内 / 容量不足 / 旅のあとのバックアップ */
async function safetyCards(trips, phase, daysUntil) {
  if (!trips.length || isPreviewBuild()) return null;
  const cards = [];
  const notice = (tone, ic, title, text, buttons) => h('div.notice-card' + (tone ? '.' + tone : ''),
    h('span.notice-icon', icon(ic, 22)),
    h('div.notice-text', h('strong', title), h('span', text), h('div.notice-actions', buttons)));

  // 1) iPhone の Safari（ホーム画面に未追加）は 7 日間使わないとデータが消えることがある
  if (!isNative() && isIOS() && !isStandalone() && !snoozed('tm-ios-guide')) {
    const card = notice('warn', 'warning', 'ホーム画面に追加してください',
      'iPhone の Safari では、ホーム画面に追加していないと、7日間開かなかったときに写真や記録が消えることがあります。', [
        h('button.btn.primary.small', { onclick: showIOSGuide }, '追加のしかた'),
        h('button.btn.small', { onclick: () => { snooze('tm-ios-guide', 3); card.remove(); } }, 'あとで'),
      ]);
    cards.push(card);
  }

  // 2) 保存容量がいっぱいに近い
  try {
    const est = await navigator.storage?.estimate?.();
    if (est?.quota && est.usage / est.quota >= 0.8) {
      cards.push(notice('warn', 'warning', '保存容量が残りわずかです',
        `使用中 ${mb(est.usage)} / 上限の目安 ${mb(est.quota)}。バックアップしてから、古い旅の動画を整理しましょう。`,
        [h('button.btn.primary.small', { onclick: () => backupTrips() }, icon('download', 14), 'すべてバックアップ')]));
    }
  } catch { /* 非対応 */ }

  // 3) 旅が終わったのにまだバックアップしていない（写真がある旅だけ）
  const media = await db.getAll('media');
  const need = trips.filter((t) => phase(t) === 'past' && !t.backedUpAt && -daysUntil(t.endDate || t.startDate) <= 60
    && media.some((m) => m.tripId === t.id) && !snoozed('tm-bk-' + t.id));
  for (const t of need.slice(0, 1)) {
    const card = notice('', 'shield', `「${t.title}」をバックアップしましょう`,
      '写真や記録は、この端末の中にだけ保存されています。ファイルに保存しておくと安心です。', [
        h('button.btn.primary.small', { onclick: async () => { await backupTrips(t); card.remove(); } }, icon('download', 14), 'バックアップ'),
        h('button.btn.small', { onclick: () => { snooze('tm-bk-' + t.id, 7); card.remove(); } }, 'あとで'),
      ]);
    cards.push(card);
  }
  return cards.length ? h('div.notice-stack', cards) : null;
}

function showIOSGuide() {
  modal({
    title: 'ホーム画面に追加する',
    content: h('div.form',
      h('ol.about-steps',
        h('li', 'Safari の下にある ', h('strong', '共有ボタン'), '（四角から矢印が出ているマーク）を押します。'),
        h('li', 'メニューを下にスクロールして ', h('strong', '「ホーム画面に追加」'), ' を選びます。'),
        h('li', '右上の ', h('strong', '「追加」'), ' を押します。'),
        h('li', 'ホーム画面にできた TravelMemory のアイコンから開きます。'),
      ),
      h('p', h('strong', 'すでに旅を作っている場合'), '：ホーム画面のアプリと Safari ではデータが別々です。先にこの画面で「すべてバックアップ」してから、ホーム画面のアプリで「メニュー → ファイルから読み込む」を使ってください。'),
      h('p.hint', 'ホーム画面から開いたアプリでは、データが自動で消えることはありません。'),
    ),
    actions: [{ label: 'すべてバックアップ', onClick: () => { backupTrips(); } }, { label: 'わかった', primary: true }],
  });
}
const mb = (b) => (b == null ? '不明' : b > 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : `${(b / 1048576).toFixed(0)} MB`);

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
  const tabs = h('nav.tabs', { 'aria-label': '旅のメニュー' }, NAV.map((n) => {
    const active = n.id === view.id || n.also?.includes(view.id);
    return h('a.tab' + (active ? '.active' : ''), { href: `#/trip/${tripId}/${n.id}`, 'aria-current': active ? 'page' : null },
      h('span.tab-ic', icon(n.icon, 22)), h('span.tab-label', n.title));
  }));

  const root = h('main.page.view-' + view.id);
  app.append(header, tabs, root);

  const ctx = {
    trip, tripId, sub, navigate,
    refreshTrip: async () => {
      Object.assign(trip, await db.get('trips', tripId));
      // 上部バーのタイトル・日付も最新にする
      const d = tripDays(trip);
      header.querySelector('.trip-title h2').textContent = trip.title;
      header.querySelector('.trip-title small').textContent = [trip.destination, d.length ? `${fmtDate(d[0])} – ${fmtDate(d.at(-1))}（${d.length}日間）` : ''].filter(Boolean).join(' · ');
      return trip;
    },
  };
  cleanup = await view.render(root, ctx);
}

window.addEventListener('hashchange', route);
initNative();
route();
if (!isNative()) registerSW(); // アプリ版はファイルを同梱しているので Service Worker 不要
