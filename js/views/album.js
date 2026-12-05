// アルバム: 旅の写真・動画の一覧／ビューア／編集
import { db, mediaURL, addMediaFiles, deleteMedia, onChange, MAX_IMAGE_BYTES, MAX_VIDEO_BYTES } from '../db.js';
import { readExifDate } from '../exif.js';
import { h, icon, modal, toast, confirmDialog, empty, pickFiles, fmtDate, tripDays, ymd, fmtDuration } from '../ui.js';
import { saveOrShare, isNative } from '../native.js';
// このファイルでは t をタグ名の変数に使っているので、翻訳関数は tr として読み込む
import { t as tr, locale } from '../i18n.js';

const SORT_KEY = 'tm-album-sort';

// ---------- 小物ユーティリティ ----------
function fmtBytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i > 0 && n < 10 ? 1 : 0)} ${u[i]}`;
}
const pad = (n) => String(n).padStart(2, '0');
/** 年・月・日・曜日（表示言語に合わせる） */
const FULL_DATE = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short' });
/** ISO -> datetime-local 用 'YYYY-MM-DDTHH:MM'（ローカル時刻） */
function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fmtFull(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return tr('日時不明');
  return `${FULL_DATE.format(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function splitTags(str) { return String(str || '').split(/[,、，]/); }
function normTags(arr) {
  const out = [];
  for (let t of arr) {
    t = String(t || '').trim().replace(/^#+/, '').trim();
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}
function timeOf(m) {
  const t = Date.parse(m.takenAt || m.createdAt || '');
  return isNaN(t) ? null : t;
}
function dayKey(m) {
  const t = timeOf(m);
  return t == null ? 'unknown' : ymd(t);
}
function isEditable(el) {
  return el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}
function loadSort() {
  try { return localStorage.getItem(SORT_KEY) === 'desc' ? 'desc' : 'asc'; } catch { return 'asc'; }
}
function saveSort(v) { try { localStorage.setItem(SORT_KEY, v); } catch { /* 無視 */ } }
function debounce(fn, ms) {
  let t = null;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => { t = null; fn(...a); }, ms); };
  d.flush = (...a) => { if (t) { clearTimeout(t); t = null; fn(...a); } };
  d.cancel = () => { clearTimeout(t); t = null; };
  return d;
}

// ---------- 一括取り込みの振り分け ----------
/** 'YYYY-MM-DD' -> 'M/D'（表示言語の書式） */
function mdOf(s) { return fmtDate(s, 'md'); }
/** 旅の日程 { start, end }（'YYYY-MM-DD'）。日程が無ければ null */
function tripRange(t) {
  if (!t?.startDate) return null;
  return { start: t.startDate, end: t.endDate && t.endDate >= t.startDate ? t.endDate : t.startDate };
}
/** 「写真 20枚・動画 2本」 */
function countLabel(items) {
  const v = items.filter((it) => it.type === 'video').length;
  const p = items.length - v;
  return [p ? tr('写真 {n}枚', { n: p }) : '', v ? tr('動画 {n}本', { n: v }) : ''].filter(Boolean).join(tr('・'));
}
/** 各ファイルの撮影日時を読む（写真は EXIF → 更新日時、動画は更新日時）。中止されたら null */
async function scanFiles(files, onStep, isStopped) {
  const out = [];
  for (let i = 0; i < files.length; i++) {
    if (isStopped()) return null;
    const file = files[i];
    const type = file.type.startsWith('video/') ? 'video' : 'image';
    let time = null;
    if (type === 'image') { try { time = await readExifDate(file); } catch { time = null; } }
    if (!(time instanceof Date) || isNaN(time)) time = new Date(file.lastModified || Date.now());
    out.push({ file, type, time });
    // 数件ごとに描画の機会を渡して UI を止めない
    if (i % 4 === 3 || i === files.length - 1) { onStep(i + 1); await new Promise((r) => setTimeout(r, 0)); }
  }
  return out;
}
/**
 * 撮影日で振り分ける。items: [{file,type,time:Date}]
 * 戻り値 { own: この旅の日程|null, inRange, others: [{trip, range, items}], outside }
 */
export function classifyImport(items, trip, trips = []) {
  const own = tripRange(trip);
  if (!own) return { own: null, inRange: items.slice(), others: [], outside: [] };
  const ranges = trips.filter((t) => t.id !== trip.id).map((t) => ({ trip: t, range: tripRange(t) })).filter((x) => x.range)
    .sort((a, b) => a.range.start.localeCompare(b.range.start));
  const inRange = [], outside = [];
  const others = new Map();
  for (const it of items) {
    const d = ymd(it.time);
    if (d >= own.start && d <= own.end) { inRange.push(it); continue; }
    const hit = ranges.find((x) => d >= x.range.start && d <= x.range.end);
    if (!hit) { outside.push(it); continue; }
    if (!others.has(hit.trip.id)) others.set(hit.trip.id, { trip: hit.trip, range: hit.range, items: [] });
    others.get(hit.trip.id).items.push(it);
  }
  return { own, inRange, others: [...others.values()], outside };
}

export default {
  id: 'album',
  title: tr('アルバム'),
  icon: 'album',

  async render(root, ctx) {
    root.classList.add('album-root');
    const S = {
      all: [],
      filter: 'all',          // all | image | video | fav
      tag: null,              // 絞り込み中のタグ
      tagsOpen: false,        // タグ絞り込みの表示
      sort: loadSort(),       // asc | desc
      selecting: false,
      selected: new Set(),
      busy: false,
      loaded: false,
    };
    let disposed = false;
    let viewer = null;
    const days = tripDays(ctx.trip);

    // ---------- 骨組み ----------
    const head = h('div.album-head');
    const tools = h('div.album-tools');
    const progress = h('div.album-progress', { hidden: true });
    const body = h('div.album-body');
    const selBar = h('div.album-selbar', { hidden: true });
    const dropOverlay = h('div.album-drop', { 'aria-hidden': 'true' },
      h('div.album-drop-inner',
        icon('upload', 44),
        h('strong', tr('ここにドロップして追加')),
        h('span', tr('写真・動画をこの旅のアルバムに取り込みます')),
      ));
    root.append(head, tools, progress, body, selBar, dropOverlay);

    const byId = (id) => S.all.find((m) => m.id === id);
    const allTags = () => {
      const count = new Map();
      for (const m of S.all) for (const t of m.tags || []) count.set(t, (count.get(t) || 0) + 1);
      return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], locale));
    };

    function visible() {
      let list = S.all;
      if (S.filter === 'image') list = list.filter((m) => m.type === 'image');
      else if (S.filter === 'video') list = list.filter((m) => m.type === 'video');
      else if (S.filter === 'fav') list = list.filter((m) => m.favorite);
      if (S.tag) list = list.filter((m) => (m.tags || []).includes(S.tag));
      const dir = S.sort === 'desc' ? -1 : 1;
      return list.slice().sort((a, b) => {
        const ta = timeOf(a), tb = timeOf(b);
        if (ta == null && tb == null) return 0;
        if (ta == null) return 1;           // 日時不明は常に最後
        if (tb == null) return -1;
        return (ta - tb) * dir;
      });
    }

    function dayLabel(key) {
      if (key === 'unknown') return { title: tr('日時不明'), note: null, tag: null };
      const i = days.indexOf(key);
      // 旅程内の日は参考のフォトブックのように枠付きの「DAY n」＋明朝の日付
      if (i >= 0) return { title: fmtDate(key), note: null, tag: `DAY ${i + 1}`, label: tr('{n}日目 {date}', { n: i + 1, date: fmtDate(key) }) }; // i18n-ok
      const thisYear = (days[0] || ymd()).slice(0, 4);
      const title = key.slice(0, 4) !== thisYear ? FULL_DATE.format(new Date(key + 'T00:00:00')) : fmtDate(key);
      let note = null;
      if (days.length) note = key < days[0] ? tr('旅行前') : tr('旅行後');
      return { title, note, tag: null };
    }

    // ---------- データ読み込み ----------
    async function load() {
      const list = await db.byTrip('media', ctx.tripId);
      if (disposed) return;
      S.all = list;
      S.loaded = true;
      for (const id of [...S.selected]) if (!byId(id)) S.selected.delete(id);
      if (S.tag && !allTags().some(([t]) => t === S.tag)) S.tag = null;
      renderAll();
      viewer?.sync();
    }
    let reloadTimer = null;
    const scheduleReload = () => { clearTimeout(reloadTimer); reloadTimer = setTimeout(load, 150); };
    const offChange = onChange((store, obj) => {
      if (store !== 'media') return;
      if (obj.deleted || obj.tripId === ctx.tripId) scheduleReload();
    });

    // ---------- 描画 ----------
    function renderAll() { renderHead(); renderTools(); renderBody(); renderSelBar(); }

    function renderHead() {
      const photos = S.all.filter((m) => m.type === 'image').length;
      const videos = S.all.filter((m) => m.type === 'video').length;
      const size = S.all.reduce((s, m) => s + (m.blob?.size || 0), 0);
      head.replaceChildren(
        h('div.album-title',
          h('p.eyebrow', { 'aria-hidden': 'true' }, 'Photo Album'), // i18n-ok
          h('h2', tr('アルバム')),
          h('p.album-stats.muted', S.loaded ? tr('写真 {p}枚・動画 {v}本・合計 {size}', { p: photos, v: videos, size: fmtBytes(size) }) : tr('読み込み中…')),
        ),
        h('div.album-head-actions',
          S.all.length ? h('button.btn' + (S.selecting ? '.is-on' : ''), {
            type: 'button', onclick: () => setSelecting(!S.selecting), 'aria-pressed': String(S.selecting),
          }, icon(S.selecting ? 'close' : 'check', 16), S.selecting ? tr('選択を終了') : tr('選択')) : null,
          // 空のときは空状態のボタンだけにする（主ボタンは常に 1 つ）
          S.all.length ? h('button.btn.primary', { type: 'button', onclick: upload, disabled: S.busy }, icon('plus', 16), tr('写真・動画を追加')) : null,
        ),
      );
    }

    function renderTools() {
      if (!S.all.length) { tools.replaceChildren(); tools.hidden = true; return; }
      tools.hidden = false;
      const counts = {
        all: S.all.length,
        image: S.all.filter((m) => m.type === 'image').length,
        video: S.all.filter((m) => m.type === 'video').length,
        fav: S.all.filter((m) => m.favorite).length,
      };
      const seg = h('div.album-seg', { role: 'tablist', 'aria-label': tr('種類で絞り込み') },
        [['all', tr('全て')], ['image', tr('写真')], ['video', tr('動画')], ['fav', tr('お気に入り')]].map(([k, label]) =>
          h('button.album-seg-btn' + (S.filter === k ? '.active' : ''), {
            type: 'button', role: 'tab', 'aria-selected': String(S.filter === k),
            onclick: () => { S.filter = k; renderTools(); renderBody(); },
          }, k === 'fav' ? icon('heart', 14) : null, label, h('span.album-count', counts[k]))));

      const sort = h('select.album-sort', {
        'aria-label': tr('並び順'),
        onchange: (e) => { S.sort = e.target.value; saveSort(S.sort); renderBody(); },
      },
      h('option', { value: 'asc', selected: S.sort === 'asc' }, tr('撮影日時 昇順（古い順）')),
      h('option', { value: 'desc', selected: S.sort === 'desc' }, tr('撮影日時 降順（新しい順）')));

      const tags = allTags();
      const tagsOpen = S.tagsOpen || !!S.tag;
      const tagToggle = tags.length ? h('button.album-tagtoggle' + (tagsOpen ? '.open' : '') + (S.tag ? '.active' : ''), {
        type: 'button', 'aria-expanded': String(tagsOpen), 'aria-controls': 'album-tagrow',
        onclick: () => { S.tagsOpen = !tagsOpen; if (!S.tagsOpen) S.tag = null; renderTools(); renderBody(); },
      }, icon('tag', 15), h('span', S.tag ? S.tag : tr('タグ')), icon(tagsOpen ? 'up' : 'down', 14)) : null;

      const tagRow = tags.length && tagsOpen ? h('div.album-tagrow#album-tagrow', { role: 'group', 'aria-label': tr('タグで絞り込み') },
        tags.map(([t, n]) => h('button.album-tag' + (S.tag === t ? '.active' : ''), {
          type: 'button', 'aria-pressed': String(S.tag === t),
          onclick: () => { S.tag = S.tag === t ? null : t; if (!S.tag) S.tagsOpen = true; renderTools(); renderBody(); },
        }, icon('tag', 12), h('span.album-tag-name', t), h('span.album-count', n))),
        S.tag ? h('button.album-tag.clear', { type: 'button', onclick: () => { S.tag = null; S.tagsOpen = true; renderTools(); renderBody(); } }, icon('close', 12), tr('解除')) : null,
      ) : null;

      tools.replaceChildren(h('div.album-tools-row', seg, h('div.album-tools-sub', sort, tagToggle)), tagRow);
    }

    function thumbEl(m) {
      if (m.thumb || m.type === 'image') {
        const img = h('img', {
          src: mediaURL(m, 'thumb'), alt: m.caption || m.name || '', loading: 'lazy', decoding: 'async', draggable: false,
        });
        img.addEventListener('error', () => img.replaceWith(h('div.album-ph', icon(m.type === 'video' ? 'vlog' : 'album', 28))), { once: true });
        return img;
      }
      return h('div.album-ph', icon(m.type === 'video' ? 'vlog' : 'album', 28));
    }

    function tileEl(m, ids) {
      const sel = S.selected.has(m.id);
      const label = `${m.type === 'video' ? tr('動画') : tr('写真')} ${fmtFull(m.takenAt)}${m.caption ? ' ' + m.caption : ''}`;
      const tile = h('button.album-tile' + (sel ? '.selected' : ''), {
        type: 'button', dataset: { id: m.id }, 'aria-label': label,
        'aria-pressed': S.selecting ? String(sel) : null,
        onclick: () => (S.selecting ? toggleSel(m.id, tile) : openViewer(ids, m.id)),
      },
      thumbEl(m),
      m.type === 'video' ? h('span.album-badge.video', icon('play', 10), m.duration ? fmtDuration(m.duration) : tr('動画')) : null,
      m.favorite ? h('span.album-fav', { title: tr('お気に入り') }, icon('heart', 15)) : null,
      ctx.trip.coverMediaId === m.id ? h('span.album-badge.cover', tr('カバー')) : null,
      S.selecting ? h('span.album-check', sel ? icon('check', 14) : null) : null,
      m.caption ? h('span.album-cap', m.caption) : null,
      );
      return tile;
    }

    function renderBody() {
      root.classList.toggle('album-selecting', S.selecting);
      if (!S.all.length) {
        body.replaceChildren(empty('album', tr('まだ写真・動画がありません'),
          tr('ここに写真や動画をドラッグ＆ドロップするか、ボタンから追加してください。旅の記録で追加した写真もここに集まります。'),
          h('button.btn.primary', { type: 'button', onclick: upload }, icon('upload', 16), tr('写真・動画を追加'))));
        return;
      }
      const list = visible();
      if (!list.length) {
        body.replaceChildren(empty('album', tr('条件に合う写真・動画がありません'), tr('絞り込みを変更してください。'),
          h('button.btn', { type: 'button', onclick: () => { S.filter = 'all'; S.tag = null; S.tagsOpen = false; renderTools(); renderBody(); } }, tr('絞り込みを解除'))));
        return;
      }
      const ids = list.map((m) => m.id);
      const groups = [];
      for (const m of list) {
        const k = dayKey(m);
        let g = groups.at(-1);
        if (!g || g.key !== k) { g = { key: k, items: [] }; groups.push(g); }
        g.items.push(m);
      }
      body.replaceChildren(...groups.map((g) => {
        const { title, note, tag, label } = dayLabel(g.key);
        const groupIds = g.items.map((m) => m.id);
        const allSel = groupIds.every((id) => S.selected.has(id));
        return h('section.album-day',
          h('div.album-day-head',
            tag ? h('span.frame-label.album-day-tag', { 'aria-hidden': 'true' }, tag) : null,
            h('h3', label ? { 'aria-label': label } : null, title),
            note ? h('span.album-day-note', note) : null,
            h('span.album-day-count.muted', tr('{n}件', { n: g.items.length })),
            S.selecting ? h('button.btn.small.album-day-sel', {
              type: 'button',
              onclick: () => {
                for (const id of groupIds) { if (allSel) S.selected.delete(id); else S.selected.add(id); }
                renderBody(); renderSelBar();
              },
            }, allSel ? tr('この日の選択を解除') : tr('この日を選択')) : null,
          ),
          h('div.album-grid', g.items.map((m) => tileEl(m, ids))),
        );
      }));
    }

    // ---------- 複数選択 ----------
    function setSelecting(on) {
      S.selecting = on;
      if (!on) S.selected.clear();
      renderHead(); renderBody(); renderSelBar();
    }
    function toggleSel(id, tile) {
      if (S.selected.has(id)) S.selected.delete(id); else S.selected.add(id);
      const sel = S.selected.has(id);
      tile.classList.toggle('selected', sel);
      tile.setAttribute('aria-pressed', String(sel));
      tile.querySelector('.album-check')?.replaceChildren(...(sel ? [icon('check', 14)] : []));
      renderSelBar();
    }
    const selItems = () => [...S.selected].map(byId).filter(Boolean);

    function renderSelBar() {
      selBar.hidden = !S.selecting;
      if (!S.selecting) { selBar.replaceChildren(); return; }
      const n = S.selected.size;
      const items = selItems();
      const allFav = items.length && items.every((m) => m.favorite);
      const vis = visible().map((m) => m.id);
      const allVisSel = vis.length && vis.every((id) => S.selected.has(id));
      selBar.replaceChildren(
        h('div.album-selbar-info',
          h('strong', tr('{n}件選択中', { n })),
          h('button.album-linkbtn', {
            type: 'button',
            onclick: () => {
              if (allVisSel) vis.forEach((id) => S.selected.delete(id)); else vis.forEach((id) => S.selected.add(id));
              renderBody(); renderSelBar();
            },
          }, allVisSel ? tr('選択解除') : tr('すべて選択')),
          h('button.icon-btn.album-selbar-close', { type: 'button', 'aria-label': tr('選択を終了'), onclick: () => setSelecting(false) }, icon('close', 18)),
        ),
        h('div.album-selbar-actions',
          h('button.btn.small', { type: 'button', disabled: !n, onclick: bulkFavorite }, icon('heart', 14), allFav ? tr('お気に入り解除') : tr('お気に入り')),
          h('button.btn.small', { type: 'button', disabled: !n, onclick: bulkTag }, icon('tag', 14), tr('タグ追加')),
          h('button.btn.small.danger', { type: 'button', disabled: !n, onclick: bulkDelete }, icon('trash', 14), tr('削除')),
        ),
      );
    }

    async function bulkFavorite() {
      const items = selItems();
      if (!items.length) return;
      const val = !items.every((m) => m.favorite);
      for (const m of items) { m.favorite = val; await db.put('media', m); }
      toast(val ? tr('{n}件をお気に入りにしました', { n: items.length }) : tr('{n}件のお気に入りを解除しました', { n: items.length }));
      renderAll();
    }

    function bulkTag() {
      const items = selItems();
      if (!items.length) return;
      const input = h('input', { placeholder: tr('例: 紅葉, 食べ物, 夜景'), autocomplete: 'off' });
      const sugg = allTags().map(([t]) => t);
      const content = h('div.form',
        h('label.field', h('span.field-label', tr('{n}件に追加するタグ（カンマ区切り）', { n: items.length })), input),
        sugg.length ? h('div.album-sugg',
          h('span.hint', tr('使用中のタグ:')),
          sugg.slice(0, 20).map((t) => h('button.album-tag', {
            type: 'button',
            onclick: () => {
              const cur = normTags(splitTags(input.value));
              if (!cur.includes(t)) input.value = [...cur, t].join(', ');
              input.focus();
            },
          }, icon('tag', 12), h('span.album-tag-name', t)))) : null,
      );
      const apply = async () => {
        const add = normTags(splitTags(input.value));
        if (!add.length) { toast(tr('タグを入力してください')); return false; }
        for (const m of items) { m.tags = normTags([...(m.tags || []), ...add]); await db.put('media', m); }
        toast(tr('{n}件にタグを追加しました', { n: items.length }));
        renderAll();
      };
      const dlg = modal({
        title: tr('タグを追加'), content,
        actions: [{ label: tr('キャンセル') }, { label: tr('追加'), primary: true, onClick: apply }],
      });
      input.addEventListener('keydown', async (e) => {
        if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if ((await apply()) !== false) dlg.close(); }
      });
    }

    async function bulkDelete() {
      const items = selItems();
      if (!items.length) return;
      if (!(await confirmDialog(tr('選択した{n}件の写真・動画を削除します。旅の記録からも外れます。元に戻せません。', { n: items.length }), { okLabel: tr('削除') }))) return;
      await removeMedia(items);
      S.selected.clear();
      toast(tr('{n}件削除しました', { n: items.length }));
      await load();
    }

    /** 削除（カバーだった場合は解除） */
    async function removeMedia(items) {
      for (const m of items) await deleteMedia(m);
      if (items.some((m) => m.id === ctx.trip.coverMediaId)) {
        await db.put('trips', { ...ctx.trip, coverMediaId: null });
        await ctx.refreshTrip();
      }
    }

    // ---------- 取り込み ----------
    async function upload() {
      const files = await pickFiles({ accept: 'image/*,video/*', multiple: true });
      if (files.length) importFiles(files);
    }

    let importCtl = null; // 取り込み中の { stop(), closeModal() }

    /** 選んだファイルを「撮影日の確認 → 振り分け確認 → 取り込み」の順で追加する */
    async function importFiles(files) {
      files = files.filter((f) => /^(image|video)\//.test(f.type));
      if (!files.length) { toast(tr('写真・動画のファイルを選んでください')); return; }
      if (S.busy) { toast(tr('取り込み中です。完了までお待ちください')); return; }
      S.busy = true; renderHead();
      const ctl = importCtl = { stopped: false, stop() { this.stopped = true; }, closeModal: null };
      try {
        // 1. 撮影日時の確認
        const bar = showProgress(tr('写真を確認しています…'), files.length, () => ctl.stop());
        const items = await scanFiles(files, bar.step, () => ctl.stopped || disposed);
        bar.done();
        if (!items || disposed) { if (!disposed) toast(tr('取り込みを中止しました')); return; }

        // 2. 振り分け（旅の日程が無ければそのまま全部この旅へ）
        const trips = await db.getAll('trips');
        const plan = classifyImport(items, ctx.trip, trips);
        let list;
        if (!plan.own || (!plan.others.length && !plan.outside.length)) {
          list = items.map((it) => ({ ...it, target: ctx.trip }));
        } else {
          list = await confirmImport(plan, ctl);
          if (!list || disposed) return;
          if (!list.length) { toast(tr('追加する写真・動画がありません')); return; }
        }

        // 3. 取り込み
        await runImport(list, ctl);
      } catch (e) {
        console.error(e);
        if (!disposed) toast(tr('取り込みに失敗しました: {msg}', { msg: e.message || e }));
      } finally {
        if (importCtl === ctl) importCtl = null;
        S.busy = false;
        if (!disposed) { hideProgress(); renderHead(); await load(); }
      }
    }

    /** 進捗表示（中止ボタン付き）。step(i) で更新 */
    function showProgress(label, total, onStop) {
      const fill = h('span');
      const barEl = h('div.album-progress-bar', { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-label': label }, fill);
      const text = h('span.album-progress-text');
      const stopBtn = h('button.btn.small.album-progress-stop', {
        type: 'button', onclick: () => { stopBtn.disabled = true; stopBtn.textContent = tr('中止しています…'); onStop(); },
      }, tr('中止'));
      progress.replaceChildren(h('div.album-progress-row', h('span.album-spinner'), text, stopBtn), barEl);
      progress.hidden = false;
      const step = (i) => {
        text.textContent = tr('{label} {i} / {total}', { label, i, total });
        fill.style.width = `${total ? Math.round((i / total) * 100) : 0}%`;
        barEl.setAttribute('aria-valuenow', String(i));
      };
      step(0);
      return { step, done: hideProgress };
    }
    function hideProgress() { progress.hidden = true; progress.replaceChildren(); }

    /** 振り分けの確認モーダル。追加する [{file,type,time,target}] を返す（キャンセルは null） */
    function confirmImport(plan, ctl) {
      return new Promise((resolve) => {
        const urls = [];
        const choices = []; // { input, items, target }
        let result = null;

        const thumbs = (items) => h('div.album-imp-thumbs',
          items.slice(0, 6).map((it) => {
            if (it.type !== 'image') return h('span.album-imp-thumb.is-video', icon('vlog', 18));
            const url = URL.createObjectURL(it.file);
            urls.push(url);
            const img = h('img', { src: url, alt: '', decoding: 'async', draggable: false });
            img.addEventListener('error', () => img.replaceWith(icon('album', 18)), { once: true });
            return h('span.album-imp-thumb', img);
          }),
          items.length > 6 ? h('span.album-imp-more', `+${items.length - 6}`) : null);

        const choice = (label, items, target, checked) => {
          const input = h('input', { type: 'checkbox', checked, onchange: update });
          choices.push({ input, items, target });
          return h('div.album-imp-choice',
            h('label.album-imp-check', input, h('span', label), h('span.album-imp-n.muted', countLabel(items))),
            thumbs(items));
        };
        const section = (title, total, ...kids) => h('section.album-imp-group',
          h('h4.album-imp-title', h('span', title), h('span.chip', tr('{n}件', { n: total }))), ...kids);

        const { own, inRange, others, outside } = plan;
        const otherTotal = others.reduce((s, g) => s + g.items.length, 0);
        const content = h('div.album-imp',
          h('p.album-imp-lead.muted', tr('撮影日で振り分けました。追加するものにチェックを入れてください。')),
          inRange.length ? section(tr('この旅の期間（{start}〜{end}）', { start: mdOf(own.start), end: mdOf(own.end) }), inRange.length,
            choice(tr('この旅に追加する'), inRange, ctx.trip, true)) : null,
          others.length ? section(tr('ほかの旅の期間'), otherTotal,
            ...others.map((g) => choice(tr('『{title}』に追加する（{start}〜{end}）', { title: g.trip.title || tr('無題の旅'), start: mdOf(g.range.start), end: mdOf(g.range.end) }), g.items, g.trip, true))) : null,
          outside.length ? section(tr('期間外'), outside.length,
            h('p.album-imp-note.muted', tr('旅の日程の前後に撮られたものです。')),
            choice(tr('この旅に追加する'), outside, ctx.trip, false)) : null,
        );

        const m = modal({
          title: tr('追加する写真・動画の確認'), content,
          actions: [
            { label: tr('キャンセル') },
            {
              label: tr('追加する'), primary: true,
              onClick: () => { result = choices.filter((c) => c.input.checked).flatMap((c) => c.items.map((it) => ({ ...it, target: c.target }))); },
            },
          ],
          onClose: () => { urls.forEach((u) => URL.revokeObjectURL(u)); urls.length = 0; ctl.closeModal = null; resolve(result); },
        });
        ctl.closeModal = m.close;
        const okBtn = m.el.querySelector('.modal-foot .btn.primary');
        function update() {
          const n = choices.reduce((s, c) => s + (c.input.checked ? c.items.length : 0), 0);
          if (!okBtn) return;
          okBtn.textContent = n ? tr('{n}件を追加する', { n }) : tr('追加する');
          okBtn.disabled = !n;
        }
        update();
      });
    }

    /** 重複を除いて 1 件ずつ取り込む（進捗・中止対応） */
    async function runImport(list, ctl) {
      const known = new Map(); // tripId -> Set(name+size)
      const keyOf = (name, size) => `${name}\u0000${size}`;
      const queue = [];
      let dup = 0, dupVideo = false, big = 0;
      for (const it of list) {
        const tid = it.target.id;
        if (!known.has(tid)) {
          const ms = await db.byTrip('media', tid);
          known.set(tid, new Set(ms.map((m) => keyOf(m.name, m.blob?.size))));
        }
        const set = known.get(tid);
        const k = keyOf(it.file.name, it.file.size);
        if (set.has(k)) { dup++; if (it.type === 'video') dupVideo = true; continue; }
        set.add(k); // 同じファイルを 2 回選んだ場合も 1 回だけ
        if (it.file.size > (it.type === 'video' ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES)) { big++; continue; }
        queue.push(it);
      }
      if (disposed) return;

      let added = 0;
      const perTrip = new Map(); // 他の旅に追加した件数
      if (queue.length) {
        const bar = showProgress(tr('追加しています…'), queue.length, () => ctl.stop());
        for (let i = 0; i < queue.length; i++) {
          if (ctl.stopped || disposed) break;
          const it = queue[i];
          try {
            const n = (await addMediaFiles(it.target.id, [it.file])).length;
            added += n;
            if (n && it.target.id !== ctx.tripId) {
              const p = perTrip.get(it.target.id) || { title: it.target.title || tr('無題の旅'), n: 0 };
              p.n += n; perTrip.set(it.target.id, p);
            }
          } catch (e) { console.error(e); }
          bar.step(i + 1);
        }
      }
      if (disposed) return;

      const extra = [...perTrip.values()].map((p) => tr('『{title}』に {n}件', { title: p.title, n: p.n })).join(tr('、'));
      const msg = extra ? tr('{n}件を追加しました（{detail}）', { n: added, detail: extra }) : tr('{n}件を追加しました', { n: added });
      if (ctl.stopped) toast(tr('中止しました。{result}', { result: msg }), 4000);
      else if (added) toast(msg, 4000);
      else if (queue.length) toast(tr('追加できませんでした'));
      if (dup) toast(dupVideo ? tr('同じ写真・動画 {n}件はスキップしました', { n: dup }) : tr('同じ写真 {n}枚はスキップしました', { n: dup }), 4000);
      if (big) toast(tr('{n}件は大きすぎるため追加しませんでした（写真は {img} MB・動画は {vid} MB まで）', { n: big, img: MAX_IMAGE_BYTES / 1048576, vid: MAX_VIDEO_BYTES / 1048576 }), 5000);
    }

    // ---------- ドラッグ＆ドロップ ----------
    let dragDepth = 0;
    const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    const showDrop = (on) => dropOverlay.classList.toggle('show', on);
    const onDragEnter = (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; showDrop(true); };
    const onDragOver = (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; showDrop(true); };
    const onDragLeave = (e) => { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) showDrop(false); };
    const onDrop = (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth = 0; showDrop(false);
      importFiles([...e.dataTransfer.files]);
    };
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);

    // ---------- キーボード ----------
    const onKey = (e) => {
      if (document.querySelector('.overlay')) return; // 共通モーダル表示中はそちらに任せる
      if (viewer) {
        if (e.key === 'Escape') { e.preventDefault(); viewer.close(); return; }
        if (isEditable(e.target)) return;
        if (e.key === 'ArrowLeft') { e.preventDefault(); viewer.go(-1); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); viewer.go(1); }
        return;
      }
      if (S.selecting && e.key === 'Escape' && !isEditable(e.target)) setSelecting(false);
    };
    document.addEventListener('keydown', onKey);

    // ---------- ビューア ----------
    function openViewer(ids, id) {
      viewer?.close(true);
      viewer = createViewer(ids, id);
    }

    function createViewer(ids, startId) {
      let order = ids.slice();
      let idx = Math.max(0, order.indexOf(startId));
      let shownId = null;
      let video = null;
      let pendingCaption = null;
      let closed = false;

      const counter = h('span.av-counter');
      const nameEl = h('span.av-name');
      const media = h('div.av-media');
      const prevBtn = h('button.av-nav.prev', { type: 'button', 'aria-label': tr('前へ'), onclick: () => go(-1) }, icon('back', 28));
      const nextBtn = h('button.av-nav.next', { type: 'button', 'aria-label': tr('次へ'), onclick: () => go(1) }, icon('back', 28));
      const stage = h('div.av-stage', media, prevBtn, nextBtn);
      const panel = h('aside.av-panel', { 'aria-label': tr('写真の情報') });
      const infoBtn = h('button.av-icon', { type: 'button', 'aria-label': tr('情報パネルの表示切替'), title: tr('情報'), onclick: () => el.classList.toggle('no-panel') }, icon('edit', 20));
      const closeBtn = h('button.av-icon', { type: 'button', 'aria-label': tr('閉じる'), title: tr('閉じる（Esc）'), onclick: () => close() }, icon('close', 22));
      const el = h('div.album-viewer', { role: 'dialog', 'aria-modal': 'true', 'aria-label': tr('写真・動画ビューア') },
        h('div.av-top', h('div.av-top-text', counter, nameEl), h('div.av-top-actions', infoBtn, closeBtn)),
        h('div.av-main', stage, panel),
      );
      document.body.append(el);
      document.body.classList.add('album-noscroll');

      // スワイプ
      let touch = null;
      stage.addEventListener('touchstart', (e) => {
        touch = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() } : null;
      }, { passive: true });
      stage.addEventListener('touchend', (e) => {
        if (!touch) return;
        const p = e.changedTouches[0];
        const dx = p.clientX - touch.x, dy = p.clientY - touch.y;
        touch = null;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
      }, { passive: true });

      const cur = () => byId(order[idx]);

      async function save(id, patch) {
        const m = byId(id);
        if (!m) return;
        Object.assign(m, patch);
        await db.put('media', m);
      }
      const flushCaption = () => { pendingCaption?.flush(); };

      function stopVideo() { if (video) { try { video.pause(); } catch { /* 無視 */ } video.removeAttribute('src'); video.load?.(); video = null; } }

      function show() {
        flushCaption();
        stopVideo();
        const m = cur();
        if (!m) { close(); return; }
        shownId = m.id;
        if (m.type === 'video') {
          video = h('video.av-video', { src: mediaURL(m, 'full'), controls: true, playsInline: true, preload: 'metadata' });
          if (m.thumb) video.poster = mediaURL(m, 'thumb');
          media.replaceChildren(video);
        } else {
          const img = h('img.av-img', { alt: m.caption || m.name || '', draggable: false });
          // まずサムネイルを表示し、原寸が読み込めたら差し替え
          if (m.thumb) img.src = mediaURL(m, 'thumb');
          const full = new Image();
          full.onload = () => { if (shownId === m.id) img.src = full.src; };
          full.src = mediaURL(m, 'full');
          if (!m.thumb) img.src = full.src;
          media.replaceChildren(img);
        }
        updateChrome();
        renderPanel(m);
      }

      function updateChrome() {
        const m = cur();
        counter.textContent = `${idx + 1} / ${order.length}`;
        nameEl.textContent = m ? fmtFull(m.takenAt) : '';
        prevBtn.disabled = idx <= 0;
        nextBtn.disabled = idx >= order.length - 1;
      }

      function go(d) {
        const n = idx + d;
        if (n < 0 || n >= order.length) return;
        idx = n;
        show();
      }

      // ---- 情報パネル ----
      let favBtn, coverBtn, drawTags;
      function renderPanel(m) {
        const id = m.id;
        // キャプション
        const cap = h('textarea.av-caption', { rows: 3, placeholder: tr('キャプションを入力…'), value: m.caption || '' });
        pendingCaption = debounce(() => save(id, { caption: cap.value.trim() }), 500);
        cap.addEventListener('input', () => pendingCaption());
        cap.addEventListener('blur', () => pendingCaption.flush());

        // タグ（チップ入力）
        const tagWrap = h('div.av-tags');
        const tagInput = h('input.av-tag-input', { placeholder: tr('タグを追加（Enter / カンマ）'), autocomplete: 'off', enterKeyHint: 'done' });
        const suggWrap = h('div.av-sugg');
        drawTags = () => {
          const mm = byId(id);
          if (!mm) return;
          const tags = mm.tags || [];
          tagWrap.replaceChildren(
            ...tags.map((t) => h('span.av-tag', icon('tag', 12), h('span.album-tag-name', t),
              h('button', { type: 'button', 'aria-label': tr('タグ「{tag}」を削除', { tag: t }), onclick: () => setTags(tags.filter((x) => x !== t)) }, icon('close', 12)))),
            tagInput,
          );
          const sugg = allTags().map(([t]) => t).filter((t) => !tags.includes(t)).slice(0, 12);
          suggWrap.replaceChildren(...sugg.map((t) => h('button.album-tag', { type: 'button', 'aria-label': tr('タグ「{tag}」を追加', { tag: t }), onclick: () => setTags([...tags, t]) }, icon('plus', 12), h('span.album-tag-name', t))));
          suggWrap.hidden = !sugg.length;
        };
        const setTags = async (tags) => {
          await save(id, { tags: normTags(tags) });
          drawTags();
          renderTools();
        };
        const commitTags = () => {
          const parts = normTags(splitTags(tagInput.value));
          tagInput.value = '';
          if (parts.length) setTags([...(byId(id)?.tags || []), ...parts]);
        };
        tagInput.addEventListener('keydown', (e) => {
          if (e.isComposing) return;
          if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); commitTags(); }
          else if (e.key === 'Backspace' && !tagInput.value) {
            const tags = byId(id)?.tags || [];
            if (tags.length) { setTags(tags.slice(0, -1)).then(() => tagInput.focus()); }
          }
        });
        tagInput.addEventListener('input', () => { if (/[,、，]/.test(tagInput.value)) commitTags(); });
        tagInput.addEventListener('blur', () => { if (tagInput.value.trim()) commitTags(); });
        tagWrap.addEventListener('click', (e) => { if (e.target === tagWrap) tagInput.focus(); });

        // 撮影日時
        const when = h('input.av-when', { type: 'datetime-local', value: toLocalInput(m.takenAt) });
        when.addEventListener('change', async () => {
          if (!when.value) return;
          const d = new Date(when.value);
          if (isNaN(d)) return;
          await save(id, { takenAt: d.toISOString() });
          nameEl.textContent = fmtFull(d.toISOString());
          toast(tr('撮影日時を更新しました'));
        });

        // ボタン類
        favBtn = h('button.btn.av-fav', {
          type: 'button',
          onclick: async () => {
            const mm = byId(id);
            if (!mm) return;
            await save(id, { favorite: !mm.favorite });
            refreshButtons();
          },
        });
        coverBtn = h('button.btn', {
          type: 'button',
          onclick: async () => {
            await db.put('trips', { ...ctx.trip, coverMediaId: id });
            await ctx.refreshTrip();
            refreshButtons();
            renderBody();
            toast(tr('旅のカバーに設定しました'));
          },
        });
        const dlBtn = h('button.btn', {
          type: 'button',
          onclick: async () => {
            const mm = byId(id);
            if (!mm?.blob) { toast(tr('ファイルが見つかりません')); return; }
            try { await saveOrShare(mm.blob, mm.name || `${mm.type}-${mm.id}`); } catch (e) { toast(e.message || tr('保存できませんでした')); }
          },
        }, icon('download', 16), isNative() ? tr('保存・共有') : tr('ダウンロード'));
        const delBtn = h('button.btn.danger', {
          type: 'button',
          onclick: async () => {
            const mm = byId(id);
            if (!mm) return;
            if (!(await confirmDialog(mm.type === 'video' ? tr('この動画を削除します。旅の記録からも外れます。元に戻せません。') : tr('この写真を削除します。旅の記録からも外れます。元に戻せません。'), { okLabel: tr('削除') }))) return;
            pendingCaption?.cancel();
            await removeMedia([mm]);
            S.all = S.all.filter((x) => x.id !== id);
            S.selected.delete(id);
            toast(tr('削除しました'));
            renderAll();
            sync();
          },
        }, icon('trash', 16), tr('削除'));

        const info = [
          m.name,
          m.blob?.size ? fmtBytes(m.blob.size) : null,
          m.width && m.height ? `${m.width}×${m.height}` : null,
          m.type === 'video' && m.duration ? fmtDuration(m.duration) : null,
        ].filter(Boolean).join(tr(' ・ '));

        panel.replaceChildren(
          h('div.av-actions', favBtn, coverBtn),
          h('label.field', h('span.field-label', tr('キャプション')), cap),
          h('div.field', h('span.field-label', tr('タグ')), tagWrap, suggWrap),
          h('label.field', h('span.field-label', tr('撮影日時')), when, h('small.hint', tr('日時を直すと、日ごとのまとまりも変わります'))),
          h('div.av-actions', dlBtn, delBtn),
        );
        if (info) panel.append(h('p.av-info.muted', info));
        drawTags();
        refreshButtons();
        panel.scrollTop = 0;
      }

      function refreshButtons() {
        const m = cur();
        if (!m || !favBtn) return;
        favBtn.classList.toggle('is-fav', !!m.favorite);
        favBtn.setAttribute('aria-pressed', String(!!m.favorite));
        favBtn.replaceChildren(icon('heart', 16), m.favorite ? tr('お気に入り済み') : tr('お気に入り'));
        const isCover = ctx.trip.coverMediaId === m.id;
        const canCover = m.type === 'image' || !!m.thumb;
        coverBtn.disabled = isCover || !canCover;
        coverBtn.replaceChildren(icon(isCover ? 'check' : 'album', 16), isCover ? tr('カバーに設定済み') : tr('カバーに設定'));
      }

      /** 一覧の再読込後に呼ばれる（削除済みを除外、表示中の項目が変わったら再描画） */
      function sync() {
        if (closed) return;
        order = order.filter((x) => byId(x));
        if (!order.length) { close(); return; }
        idx = Math.min(idx, order.length - 1);
        if (order[idx] !== shownId) show();
        else { updateChrome(); refreshButtons(); }
      }

      function close(silent = false) {
        if (closed) return;
        closed = true;
        flushCaption();
        stopVideo();
        el.remove();
        document.body.classList.remove('album-noscroll');
        if (viewer === api) viewer = null;
        if (!silent && shownId) {
          const t = body.querySelector(`.album-tile[data-id="${CSS.escape(shownId)}"]`);
          if (t) { t.scrollIntoView({ block: 'nearest' }); t.focus({ preventScroll: true }); }
        }
      }

      const api = { go, close, sync };
      show();
      setTimeout(() => closeBtn.focus(), 0);
      return api;
    }

    /** 読み込み中のプレースホルダー（日見出し + タイル） */
    function skeleton() {
      return h('div.album-loading', { 'aria-busy': 'true', 'aria-label': tr('読み込み中') },
        h('div.album-sk-head.album-sk.skeleton'),
        h('div.album-grid', Array.from({ length: 9 }, () => h('div.album-sk-tile.album-sk.skeleton'))));
    }

    // ---------- 初期化 ----------
    renderHead();
    body.append(skeleton());
    await load();
    if (ctx.sub && byId(ctx.sub)) {
      const ids = visible().map((m) => m.id);
      openViewer(ids.includes(ctx.sub) ? ids : [ctx.sub], ctx.sub);
    }

    return () => {
      disposed = true;
      importCtl?.stop();
      importCtl?.closeModal?.();
      offChange();
      clearTimeout(reloadTimer);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
      viewer?.close(true);
      viewer = null;
      document.body.classList.remove('album-noscroll');
    };
  },
};
