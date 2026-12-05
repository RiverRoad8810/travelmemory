// 旅の記録（インサート）: 旅の途中の瞬間をすばやく記録し、日ごとのタイムラインで振り返る
import { db, onChange, mediaURL, addMediaFiles } from '../db.js';
import { h, icon, modal, toast, confirmDialog, field, empty, pickFiles, fmtDate, ymd, tripDays, fmtDuration } from '../ui.js';
import { t, locale } from '../i18n.js';
import { quickEntries } from './journal/quick.js';

// ---------------- 気分（オリジナルの顔アイコン） ----------------
// 顔の SVG（viewBox 48x48）。色は css/journal.css の .jn-face-<key> で --mf として指定する。
//   .bg 顔の地 / .ln インクの線 / .ink インクの塗り / .ck ほっぺ / .hl 目のハイライト / .tg 舌 / .tr 涙
const HAPPY_EYES = '<path class="ln" d="M13 21q3.5-5 7 0M28 21q3.5-5 7 0"/>';
const CHEEKS = '<circle class="ck" cx="11.5" cy="28" r="3"/><circle class="ck" cx="36.5" cy="28" r="3"/>';
const MOODS = [
  { key: 'best', label: t('最高'), art: HAPPY_EYES + CHEEKS + '<path class="ink" d="M14 27h20q-1 11-10 11t-10-11z"/>' },
  { key: 'fun', label: t('楽しい'), art: '<circle class="ink" cx="17" cy="21" r="2.6"/><circle class="ink" cx="31" cy="21" r="2.6"/>' + CHEEKS + '<path class="ln" d="M15 28q9 9 18 0"/>' },
  { key: 'relax', label: t('のんびり'), art: '<path class="ln" d="M13 22q3.5 3.5 7 0M28 22q3.5 3.5 7 0"/>' + CHEEKS + '<path class="ln" d="M19 31q5 3.5 10 0"/>' },
  { key: 'yum', label: t('おいしい'), art: HAPPY_EYES + '<path class="tg" d="M23 31.6q-.5 6.4 4 6.4t4-8.2"/><path class="ln" d="M15 28q9 8 18 0"/>' },
  { key: 'wow', label: t('感動'), art: '<path class="ln" d="M12 13.5l5-2.5M36 13.5l-5-2.5"/><circle class="ink" cx="17" cy="21" r="4.2"/><circle class="ink" cx="31" cy="21" r="4.2"/><circle class="hl" cx="18.4" cy="19.5" r="1.5"/><circle class="hl" cx="32.4" cy="19.5" r="1.5"/><ellipse class="ink" cx="24" cy="33" rx="4" ry="4.8"/>' },
  { key: 'tired', label: t('つかれた'), art: '<path class="ln" d="M13 21h7M28 21h7M14.5 21q2 3 4 0M29.5 21q2 3 4 0"/><path class="ln" d="M18 33q3-2.4 6 0t6 0"/>' },
  { key: 'sad', label: t('かなしい'), art: '<path class="ln" d="M12.5 17l6-3M35.5 17l-6-3"/><circle class="ink" cx="17" cy="22" r="2.4"/><circle class="ink" cx="31" cy="22" r="2.4"/><path class="tr" d="M34 27q-3 4.2 0 6q3-1.8 0-6z"/><path class="ln" d="M17 35q7-6 14 0"/>' },
];
const MOOD_BY_KEY = new Map(MOODS.map((m) => [m.key, m]));
// 旧データ（絵文字で保存）→ キー
const LEGACY_MOODS = { '😆': 'best', '😊': 'fun', '😌': 'relax', '😋': 'yum', '🤩': 'wow', '😴': 'tired', '😢': 'sad' };
/** 保存値（キー or 旧絵文字）をキーに正規化。不明なら '' */
function moodKey(v) {
  if (!v) return '';
  if (MOOD_BY_KEY.has(v)) return v;
  return LEGACY_MOODS[String(v).trim()] || '';
}
/** 気分の顔アイコン（SVG 要素） */
function moodFace(key, size = 24) {
  const m = MOOD_BY_KEY.get(key);
  if (!m) return null;
  const tpl = document.createElement('template');
  tpl.innerHTML = `<svg class="jn-face jn-face-${m.key}" viewBox="0 0 48 48" width="${size}" height="${size}" aria-hidden="true" focusable="false"><circle class="bg" cx="24" cy="24" r="21"/>${m.art}</svg>`;
  return tpl.content.firstChild;
}
/** カード用の小さな気分表示（顔 + ラベル） */
function moodTag(v) {
  const m = MOOD_BY_KEY.get(moodKey(v));
  return m ? h('span.jn-mood-tag', { title: t('気分: {mood}', { mood: m.label }) }, moodFace(m.key, 24), h('span', m.label)) : null;
}

const ACCEPT = 'image/*,video/*';
/** 年付きの日付（今年以外の日の見出し用） */
const FULL_DATE = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short' });

const pad = (n) => String(n).padStart(2, '0');
/** Date -> 'YYYY-MM-DDTHH:MM'（datetime-local 用・ローカル時刻） */
function toLocalInput(d = new Date()) {
  const dt = new Date(d);
  return `${ymd(dt)}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}
function fromLocalInput(v) {
  const dt = v ? new Date(v) : new Date();
  return (isNaN(dt) ? new Date() : dt).toISOString();
}
function hhmm(d) { const dt = new Date(d); return `${pad(dt.getHours())}:${pad(dt.getMinutes())}`; }
function mapsURL(place) { return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(place); }
const isMediaFile = (f) => f && (f.type.startsWith('image/') || f.type.startsWith('video/'));

/** 未保存ファイルのプレビュー管理（objectURL を自前で解放する） */
function createPending(onUpdate) {
  let items = []; // {file, url}
  const api = {
    get files() { return items.map((x) => x.file); },
    get size() { return items.length; },
    add(files) {
      const ok = [...files].filter(isMediaFile);
      if (ok.length < files.length) toast(t('写真・動画以外のファイルは追加できません'));
      for (const file of ok) items.push({ file, url: URL.createObjectURL(file) });
      onUpdate();
      return ok.length;
    },
    remove(item) { URL.revokeObjectURL(item.url); items = items.filter((x) => x !== item); onUpdate(); },
    clear() { items.forEach((x) => URL.revokeObjectURL(x.url)); items = []; onUpdate(); },
    render() {
      return items.map((it) => h('div.jn-thumb',
        it.file.type.startsWith('video/')
          ? [h('video', { src: it.url, muted: true, preload: 'metadata', playsInline: true }), h('span.jn-play', icon('play', 12))]
          : h('img', { src: it.url, alt: it.file.name }),
        h('button.jn-thumb-x', { type: 'button', 'aria-label': t('取り除く'), onclick: () => api.remove(it) }, icon('close', 14)),
      ));
    },
  };
  return api;
}

/** 気分ピッカー（顔 + ラベル。もう一度押すと解除） */
function moodPicker(initial = '') {
  let value = moodKey(initial);
  const btns = MOODS.map((m) => h('button.jn-mood', {
    type: 'button', 'aria-pressed': String(m.key === value), dataset: { mood: m.key },
    onclick: () => { value = value === m.key ? '' : m.key; sync(); },
  }, h('span.jn-mood-face', moodFace(m.key, 44)), h('span.jn-mood-label', m.label)));
  const sync = () => btns.forEach((b) => {
    const on = b.dataset.mood === value;
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
  });
  sync();
  const el = h('div.jn-moods', { role: 'group', 'aria-label': t('気分') }, btns);
  return { el, get value() { return value; }, set value(v) { value = moodKey(v); sync(); } };
}

/** ドラッグ&ドロップ受付 */
function enableDrop(el, onFiles) {
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  el.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; el.classList.add('jn-drag'); });
  el.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  el.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) el.classList.remove('jn-drag'); });
  el.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); depth = 0; el.classList.remove('jn-drag');
    onFiles([...e.dataTransfer.files]);
  });
}

// ---------------- ライトボックス ----------------
let activeLightbox = null;
function openLightbox(list, start = 0) {
  activeLightbox?.close();
  let i = start;
  const stage = h('div.jn-lb-stage');
  const counter = h('span.jn-lb-count');
  const caption = h('div.jn-lb-caption');
  const multi = list.length > 1;
  const go = (d) => { if (!multi) return; i = (i + d + list.length) % list.length; show(); };
  const show = () => {
    stage.querySelector('video')?.pause();
    const m = list[i];
    const src = mediaURL(m, 'full');
    stage.replaceChildren(m.type === 'video'
      ? h('video', { src, controls: true, autoplay: true, playsInline: true })
      : h('img', { src, alt: m.caption || m.name || '' }));
    counter.textContent = multi ? `${i + 1} / ${list.length}` : '';
    caption.textContent = m.caption || '';
  };
  const close = () => {
    stage.querySelector('video')?.pause();
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
    if (activeLightbox === api) activeLightbox = null;
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    else if (e.key === 'ArrowLeft') go(-1);
    else if (e.key === 'ArrowRight') go(1);
  };
  let tx = null;
  const overlay = h('div.jn-lightbox', {
    role: 'dialog', 'aria-modal': 'true', 'aria-label': t('写真・動画の表示'),
    onclick: (e) => { if (e.target === overlay || e.target === stage) close(); },
    ontouchstart: (e) => { tx = e.touches.length === 1 ? e.touches[0].clientX : null; },
    ontouchend: (e) => {
      if (tx == null) return;
      const dx = e.changedTouches[0].clientX - tx; tx = null;
      if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
    },
  },
    h('div.jn-lb-top', counter, h('button.jn-lb-btn', { 'aria-label': t('閉じる'), onclick: close }, icon('close', 22))),
    stage,
    multi ? h('button.jn-lb-btn.jn-lb-prev', { 'aria-label': t('前へ'), onclick: () => go(-1) }, icon('back', 26)) : null,
    multi ? h('button.jn-lb-btn.jn-lb-next', { 'aria-label': t('次へ'), onclick: () => go(1) }, icon('back', 26)) : null,
    caption,
  );
  document.body.append(overlay);
  document.addEventListener('keydown', onKey, true);
  show();
  const api = { close };
  activeLightbox = api;
  return api;
}

// ---------------- メディアグリッド ----------------
function mediaGrid(list) {
  if (!list.length) return null;
  const cls = list.length === 1 ? '.one' : list.length === 2 ? '.two' : '';
  return h('div.jn-media' + cls, list.map((m, idx) => h('button.jn-media-item', {
    type: 'button', 'aria-label': m.type === 'video' ? t('動画を再生') : t('写真を拡大'),
    onclick: () => openLightbox(list, idx),
  },
    h('img', { src: mediaURL(m, 'thumb'), alt: m.caption || '', loading: 'lazy' }),
    m.type === 'video' ? h('span.jn-vbadge', icon('play', 11), m.duration ? fmtDuration(m.duration) : '') : null,
  )));
}

// ---------------- 編集モーダル ----------------
function openEditor(entry, mediaById, tripId, onDone) {
  let keepIds = [...(entry.mediaIds || [])];
  const mediaBox = h('div.jn-previews');
  const pending = createPending(() => drawMedia());
  const drawMedia = () => {
    mediaBox.replaceChildren(
      ...keepIds.map((id) => mediaById.get(id)).filter(Boolean).map((m) => h('div.jn-thumb',
        h('img', { src: mediaURL(m, 'thumb'), alt: '' }),
        m.type === 'video' ? h('span.jn-play', icon('play', 12)) : null,
        h('button.jn-thumb-x', {
          type: 'button', 'aria-label': t('この記録から外す'),
          onclick: () => { keepIds = keepIds.filter((x) => x !== m.id); drawMedia(); },
        }, icon('close', 14)),
      )),
      ...pending.render(),
      h('button.jn-thumb.jn-add', { type: 'button', 'aria-label': t('写真・動画を追加'), onclick: async () => pending.add(await pickFiles({ accept: ACCEPT })) }, icon('plus', 22)),
    );
  };
  drawMedia();

  const text = h('textarea', { rows: 4, value: entry.text || '', placeholder: t('いまどうしてる？') });
  const place = h('input', { value: entry.place || '', placeholder: t('場所') });
  const when = h('input', { type: 'datetime-local', value: toLocalInput(entry.datetime) });
  const mood = moodPicker(entry.mood);

  const form = h('div.form.jn-edit',
    field(t('本文'), text),
    h('div.row', field(t('場所'), place), field(t('日時'), when)),
    field(t('気分'), mood.el),
    h('div.field', h('span.field-label', t('写真・動画')), mediaBox,
      h('small.hint', t('この記録から外しても、写真・動画はアルバムに残ります。'))),
  );
  enableDrop(form, (files) => pending.add(files));

  modal({
    title: t('記録を編集'), content: form,
    onClose: () => pending.clear(),
    actions: [
      {
        label: t('削除'), danger: true, onClick: async (close) => {
          if (!(await confirmDialog(t('この記録を削除しますか？ 添付した写真・動画は削除されず、アルバムに残ります。'), { okLabel: t('削除') }))) return false;
          await db.delete('entries', entry.id);
          close(); toast(t('記録を削除しました')); onDone();
        },
      },
      { label: t('キャンセル') },
      {
        label: t('保存'), primary: true, onClick: async () => {
          if (!text.value.trim() && !place.value.trim() && !keepIds.length && !pending.size) {
            toast(t('本文・場所・写真のいずれかを入力してください')); return false;
          }
          let added = [];
          if (pending.size) added = await addMediaFiles(tripId, pending.files);
          await db.put('entries', {
            ...entry,
            text: text.value.trim(), place: place.value.trim(), mood: mood.value,
            datetime: fromLocalInput(when.value),
            mediaIds: [...keepIds, ...added.map((m) => m.id)],
          });
          toast(t('保存しました')); onDone();
        },
      },
    ],
  });
}

// ---------------- 写真からの記録の提案 ----------------
const CLUSTER_GAP = 90 * 60 * 1000; // 90 分以上あいたら別のまとまり
const SUGGEST_MAX = 3;
const dismissKey = (tripId) => `tm-jn-dismiss-${tripId}`;
function loadDismissed(tripId) {
  try { const v = JSON.parse(localStorage.getItem(dismissKey(tripId)) || '[]'); return new Set(Array.isArray(v) ? v : []); } catch { return new Set(); }
}
function saveDismissed(tripId, set) {
  try { localStorage.setItem(dismissKey(tripId), JSON.stringify([...set])); } catch { /* 保存できなくても続行 */ }
}
/**
 * まだ記録に使われていない写真を撮影時刻でまとめる（2 枚以上のまとまりだけ・新しい順）。
 * 戻り値 [{ key: 先頭 media の id, start: ISO, items: media[] }]
 */
export function clusterSuggestions(media, entries, dismissed = new Set()) {
  const used = new Set(entries.flatMap((e) => e.mediaIds || []));
  const photos = media
    .filter((m) => m.type === 'image' && !used.has(m.id) && !isNaN(Date.parse(m.takenAt)))
    .sort((a, b) => Date.parse(a.takenAt) - Date.parse(b.takenAt));
  const clusters = [];
  let cur = null, prev = 0;
  for (const m of photos) {
    const ts = Date.parse(m.takenAt);
    if (!cur || ts - prev > CLUSTER_GAP) { cur = []; clusters.push(cur); }
    cur.push(m); prev = ts;
  }
  return clusters
    .filter((c) => c.length >= 2 && !dismissed.has(c[0].id))
    .map((c) => ({ key: c[0].id, start: c[0].takenAt, items: c }))
    .sort((a, b) => Date.parse(b.start) - Date.parse(a.start));
}

// ---------------- ビュー本体 ----------------
export default {
  id: 'journal',
  title: t('記録'),
  icon: 'journal',

  async render(root, ctx) {
    const { trip, tripId } = ctx;
    const days = tripDays(trip);
    const dayIndex = (d) => days.indexOf(d);
    let filter = 'all';
    let alive = true;
    let renderToken = 0;

    // ---- コンポーザー ----
    const previews = h('div.jn-previews');
    let attached = []; // アルバムにある写真（提案から添付）。保存時は mediaIds にそのまま入れる
    const drawPreviews = () => {
      previews.replaceChildren(
        ...attached.map((m) => h('div.jn-thumb',
          h('img', { src: mediaURL(m, 'thumb'), alt: m.caption || m.name || '' }),
          h('button.jn-thumb-x', {
            type: 'button', 'aria-label': t('取り除く'),
            onclick: () => setAttached(attached.filter((x) => x !== m)),
          }, icon('close', 14)),
        )),
        ...pending.render(),
      );
      previews.hidden = !pending.size && !attached.length;
    };
    const pending = createPending(drawPreviews);
    function setAttached(list) { attached = list; drawPreviews(); renderSuggestions(); }
    previews.hidden = true;

    const text = h('textarea.jn-text', {
      rows: 3, placeholder: t('いまどうしてる？'), 'aria-label': t('本文'),
      onkeydown: (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); post(); } },
    });
    const place = h('input', { placeholder: t('場所（例: 清水寺）'), 'aria-label': t('場所') });
    const when = h('input', { type: 'datetime-local', value: toLocalInput(), 'aria-label': t('日時') });
    const mood = moodPicker();
    const postBtn = h('button.btn.jn-post', { type: 'button', onclick: () => post() }, icon('plus', 16), h('span', t('記録を追加')));
    const attachBtn = h('button.btn.jn-attach', {
      type: 'button', onclick: async () => pending.add(await pickFiles({ accept: ACCEPT })),
    }, icon('upload', 16), h('span', t('写真・動画')));

    let posting = false;
    async function post() {
      if (posting) return;
      if (!text.value.trim() && !place.value.trim() && !pending.size && !attached.length) {
        toast(t('本文・場所・写真のいずれかを入力してください')); text.focus(); return;
      }
      posting = true; postBtn.disabled = true; postBtn.lastChild.textContent = t('保存中…');
      try {
        const added = pending.size ? await addMediaFiles(tripId, pending.files) : [];
        const entry = await db.put('entries', {
          tripId, datetime: fromLocalInput(when.value),
          text: text.value.trim(), place: place.value.trim(), mood: mood.value,
          mediaIds: [...attached.map((m) => m.id), ...added.map((m) => m.id)], createdAt: new Date().toISOString(),
        });
        text.value = ''; place.value = ''; mood.value = ''; attached = []; pending.clear();
        when.value = toLocalInput();
        if (filter !== 'all' && filter !== groupKey(ymd(entry.datetime))) filter = 'all';
        toast(added.length ? t('記録しました（写真・動画 {n} 件はアルバムにも追加）', { n: added.length }) : t('記録しました'));
        await refresh();
      } catch (e) {
        console.error(e); toast(t('保存に失敗しました: {msg}', { msg: e.message }));
      } finally {
        posting = false; postBtn.disabled = false; postBtn.lastChild.textContent = t('記録を追加');
      }
    }

    const composer = h('section.card.jn-composer', { 'aria-label': t('記録を追加') },
      text,
      h('div.jn-meta',
        h('label.jn-inline', icon('map', 16), place),
        h('label.jn-inline.jn-when', when),
      ),
      mood.el,
      previews,
      h('div.jn-actions',
        attachBtn,
        h('small.jn-tip.muted', t('ドロップ・貼り付けでも追加できます')),
        postBtn,
      ),
      h('div.jn-dropmsg', icon('upload', 28), h('span', t('ここにドロップして追加'))),
    );
    enableDrop(composer, (files) => pending.add(files));
    composer.hidden = true; // 「文章で書く」を押したときだけ開く
    /** 文章で書く欄を開いて本文にフォーカス */
    function openComposer() {
      composer.hidden = false;
      writeBtn.setAttribute('aria-expanded', 'true');
      composer.scrollIntoView({ block: 'center', behavior: 'smooth' });
      text.focus({ preventScroll: true });
    }

    // ---- 撮る（1 枚 = 1 記録。コメントは後から） ----
    const camInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true,
      onchange: () => saveQuick([...camInput.files]) });
    const shootBtn = h('button.btn.primary.jn-shoot', { type: 'button', onclick: () => camInput.click() }, icon('camera', 18), h('span', t('撮る')));
    const galleryBtn = h('button.btn.jn-gallery', { type: 'button', onclick: async () => saveQuick(await pickFiles({ accept: ACCEPT })) },
      icon('album', 16), h('span', t('ギャラリー')));
    const writeBtn = h('button.btn.jn-write', { type: 'button', 'aria-expanded': 'false', onclick: () => {
      if (composer.hidden) openComposer();
      else { composer.hidden = true; writeBtn.setAttribute('aria-expanded', 'false'); pending.clear(); setAttached([]); } // 閉じたら添付も外す（見えない添付を残さない）
    } }, icon('edit', 16), h('span', t('文章で書く')));
    const capture = h('section.card.jn-capture', { 'aria-label': t('撮る') },
      h('div.jn-capture-btns', shootBtn, galleryBtn, writeBtn),
      h('small.jn-capture-tip.muted', t('撮った写真はそのまま記録になります。コメントは後からいつでも書けます。')),
      camInput,
      h('div.jn-dropmsg', icon('upload', 28), h('span', t('ここにドロップして追加'))),
    );
    enableDrop(capture, (files) => saveQuick(files)); // 文章の欄を閉じているときのドロップ先
    let quickSaving = false;
    /** 撮った/選んだファイルを 1 件ずつ記録にする */
    async function saveQuick(files) {
      files = (files || []).filter(isMediaFile);
      if (!files.length || quickSaving) return;
      quickSaving = true;
      const btns = [shootBtn, galleryBtn, writeBtn];
      btns.forEach((b) => { b.disabled = true; });
      shootBtn.lastChild.textContent = t('保存中…');
      try {
        const added = await addMediaFiles(tripId, files);
        if (!added.length) return; // 容量不足など（理由は addMediaFiles が知らせる）
        const saved = [];
        for (const e of quickEntries(tripId, added)) saved.push(await db.put('entries', e));
        filter = 'all';
        toast(added.length > 1 ? t('{n} 件を記録しました', { n: added.length }) : t('記録しました'));
        await refresh();
        // 一覧は古い順なので、新しい記録が見える位置まで送る
        timeline.querySelector(`[data-entry-id="${saved[0]?.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      } catch (e) {
        console.error(e); toast(t('保存に失敗しました: {msg}', { msg: e.message }));
      } finally {
        quickSaving = false;
        btns.forEach((b) => { b.disabled = false; });
        shootBtn.lastChild.textContent = t('撮る');
        camInput.value = '';
      }
    }

    // 貼り付け（モーダル表示中は無視）
    const onPaste = (e) => {
      if (document.querySelector('.overlay, .jn-lightbox')) return;
      const files = [...(e.clipboardData?.files || [])].filter(isMediaFile);
      if (!files.length) return;
      e.preventDefault();
      if (composer.hidden) { saveQuick(files); return; } // 文章の欄を閉じているときは、そのまま記録にする
      const n = pending.add(files);
      if (n) toast(t('{n} 件の画像を追加しました', { n }));
    };
    document.addEventListener('paste', onPaste);

    // ---- タイムライン ----
    const chips = h('div.jn-chips', { role: 'tablist', 'aria-label': t('日で絞り込み') });
    const timeline = h('div.jn-timeline');
    const suggBox = h('section.jn-sugg', { 'aria-label': t('写真から記録を書く'), hidden: true });
    root.append(capture, composer, suggBox, chips, timeline);

    // ---- 写真からの提案 ----
    let suggestions = [];
    let suggAll = false;
    const dismissed = loadDismissed(tripId);

    /** 提案を記録欄に反映（保存はしない） */
    function useSuggestion(sg) {
      setAttached(sg.items.slice());
      when.value = toLocalInput(sg.start);
      openComposer();
    }
    function dismissSuggestion(sg) {
      dismissed.add(sg.key);
      saveDismissed(tripId, dismissed);
      suggestions = suggestions.filter((x) => x !== sg);
      renderSuggestions();
    }
    function suggCard(sg) {
      const shown = sg.items.slice(0, 4);
      const rest = sg.items.length - shown.length;
      return h('article.card.jn-sugg-card',
        h('div.jn-sugg-head',
          h('div.jn-sugg-text',
            h('strong', t('{date} {time}〜 の写真 {n}枚', { date: fmtDate(ymd(sg.start)), time: hhmm(sg.start), n: sg.items.length })),
            h('span.muted', t('この時間の記録を書きませんか？'))),
          h('button.icon-btn.jn-sugg-x', { type: 'button', 'aria-label': t('この提案を閉じる'), title: t('閉じる'), onclick: () => dismissSuggestion(sg) }, icon('close', 16)),
        ),
        h('div.jn-sugg-row',
          h('div.jn-sugg-thumbs',
            shown.map((m) => h('img', { src: mediaURL(m, 'thumb'), alt: '', loading: 'lazy', decoding: 'async' })),
            rest > 0 ? h('span.jn-sugg-more', `+${rest}`) : null),
          h('button.btn.small.jn-sugg-use', { type: 'button', onclick: () => useSuggestion(sg) }, icon('edit', 14), t('記録にする')),
        ),
      );
    }
    function renderSuggestions() {
      // 記録欄に添付中の写真を含むまとまりは出さない
      const inUse = new Set(attached.map((m) => m.id));
      const list = suggestions.filter((sg) => !sg.items.some((m) => inUse.has(m.id)));
      const vis = suggAll ? list : list.slice(0, SUGGEST_MAX);
      const more = list.length - vis.length;
      suggBox.replaceChildren(
        ...vis.map(suggCard),
        more > 0 ? h('button.jn-sugg-morebtn', { type: 'button', onclick: () => { suggAll = true; renderSuggestions(); } }, t('ほか {n}件', { n: more })) : null,
      );
      suggBox.hidden = !vis.length;
    }

    // 旅程の前後は「出発前」「帰ったあと」にまとめる
    const first = days[0] || null;
    const last = days.at(-1) || null;
    const groupKey = (d) => (first && d < first ? 'before' : last && d > last ? 'after' : d);
    const isOutside = (k) => k === 'before' || k === 'after';
    const groupLabel = (k, short = false) => {
      if (k === 'before') return t('出発前');
      if (k === 'after') return t('帰ったあと');
      const i = dayIndex(k);
      if (i >= 0) return short ? t('{n}日目', { n: i + 1 }) : t('{n}日目 {date}', { n: i + 1, date: fmtDate(k) });
      return !short && k.slice(0, 4) !== String(new Date().getFullYear()) ? FULL_DATE.format(new Date(k + 'T00:00:00')) : fmtDate(k);
    };
    const keyOrder = (k) => (k === 'before' ? '0' : k === 'after' ? '2' : '1' + k);

    async function refresh() {
      const token = ++renderToken;
      const [entries, media] = await Promise.all([db.byTrip('entries', tripId), db.byTrip('media', tripId)]);
      if (!alive || token !== renderToken) return;
      const mediaById = new Map(media.map((m) => [m.id, m]));
      suggestions = clusterSuggestions(media, entries, dismissed);
      // 削除された写真は記録欄からも外す
      if (attached.some((m) => !mediaById.has(m.id))) attached = attached.filter((m) => mediaById.has(m.id));
      drawPreviews();
      renderSuggestions();
      entries.sort((a, b) => (a.datetime || '').localeCompare(b.datetime || ''));

      const groups = new Map();
      for (const e of entries) {
        const k = groupKey(ymd(e.datetime));
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(e);
      }
      // チップ: 出発前 + 旅程の各日 + 旅程外の日（日程未設定時）+ 帰ったあと
      const chipKeys = [...new Set([...days, ...groups.keys()])].sort((a, b) => keyOrder(a).localeCompare(keyOrder(b)));
      if (filter !== 'all' && !chipKeys.includes(filter)) filter = 'all';
      const chip = (key, label, count) => h('button.jn-chip' + (filter === key ? '.on' : ''), {
        type: 'button', role: 'tab', 'aria-selected': String(filter === key),
        onclick: () => { filter = key; refresh(); },
      }, label, count ? h('span.jn-chip-n', count) : null);
      chips.replaceChildren(
        chip('all', t('全て'), entries.length),
        ...chipKeys.map((k) => chip(k, groupLabel(k, true), groups.get(k)?.length || 0)),
      );
      chips.hidden = !entries.length;

      if (!entries.length) {
        const firstSugg = suggestions[0];
        timeline.replaceChildren(empty('journal', t('まだ記録がありません'),
          firstSugg ? t('アルバムの写真から、その時間の記録を書きはじめられます。')
            : t('「撮る」で、旅の途中の「いま」を 1 枚残しましょう。写真はアルバムにも入ります。'),
          firstSugg
            ? h('button.btn', { type: 'button', onclick: () => useSuggestion(firstSugg) }, icon('album', 16), t('写真から記録を書く'))
            : null));
        return;
      }

      const shown = [...groups.keys()].sort((a, b) => keyOrder(a).localeCompare(keyOrder(b)))
        .filter((k) => filter === 'all' || k === filter);
      if (!shown.length) {
        timeline.replaceChildren(h('div.jn-none.muted', t('{group} の記録はまだありません。', { group: groupLabel(filter) })));
        return;
      }

      timeline.replaceChildren(...shown.map((k) => h('section.jn-day',
        dayHead(k, groups.get(k).length),
        h('ol.jn-list', groups.get(k).map((e) => entryCard(e, mediaById, isOutside(k)))),
      )));
    }

    /** 日の見出し: 枠付きの英字ラベル（DAY n / BEFORE / AFTER）＋明朝の日付 */
    function dayHead(k, n) {
      const i = isOutside(k) ? -1 : dayIndex(k);
      const tag = k === 'before' ? 'Before' : k === 'after' ? 'After' : i >= 0 ? `DAY ${i + 1}` : null; // i18n-ok
      const title = i >= 0 ? (k.slice(0, 4) !== String(new Date().getFullYear()) ? FULL_DATE.format(new Date(k + 'T00:00:00')) : fmtDate(k)) : groupLabel(k);
      const count = t('{n}件', { n });
      return h('h3.jn-day-head', { 'aria-label': `${groupLabel(k)} ${count}` },
        tag ? h('span.frame-label.jn-day-tag', { 'aria-hidden': 'true' }, tag) : null,
        h('span.jn-day-title', { 'aria-hidden': 'true' }, title),
        h('small.jn-day-n', { 'aria-hidden': 'true' }, count));
    }

    function entryCard(e, mediaById, withDate) {
      const list = (e.mediaIds || []).map((id) => mediaById.get(id)).filter(Boolean);
      return h('li.jn-entry', { dataset: { entryId: e.id } },
        h('div.jn-dot'),
        h('article.card.jn-card',
          h('div.jn-card-head',
            h('time.jn-time', { dateTime: e.datetime }, (withDate ? fmtDate(ymd(e.datetime)) + ' ' : '') + hhmm(e.datetime)),
            moodTag(e.mood),
            h('button.icon-btn.jn-edit-btn', { type: 'button', 'aria-label': t('編集'), onclick: () => openEditor(e, mediaById, tripId, refresh) }, icon('edit', 16)),
          ),
          e.place ? h('a.jn-place', { href: mapsURL(e.place), target: '_blank', rel: 'noopener noreferrer', title: t('Google マップで開く') },
            icon('map', 14), h('span', e.place)) : null,
          e.text ? h('p.jn-body', e.text)
            : h('button.jn-add-comment', { type: 'button', onclick: () => openEditor(e, mediaById, tripId, refresh) }, icon('edit', 14), t('コメントを書く')),
          mediaGrid(list),
        ),
      );
    }

    // 他ビュー（アルバムでの削除など）の変更にも追従
    let timer = null;
    const off = onChange((store) => {
      if (store !== 'entries' && store !== 'media') return;
      clearTimeout(timer);
      timer = setTimeout(refresh, 200);
    });

    await refresh();

    return () => {
      alive = false;
      clearTimeout(timer);
      off();
      document.removeEventListener('paste', onPaste);
      activeLightbox?.close();
      pending.clear();
    };
  },
};
