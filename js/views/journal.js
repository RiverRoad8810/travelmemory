// 旅の記録（インサート）: 旅の途中の瞬間をすばやく記録し、日ごとのタイムラインで振り返る
import { db, onChange, mediaURL, addMediaFiles } from '../db.js';
import { h, icon, modal, toast, confirmDialog, field, empty, pickFiles, fmtDate, ymd, tripDays, fmtDuration } from '../ui.js';

// ---------------- 気分（オリジナルの顔アイコン） ----------------
// 顔の SVG（viewBox 48x48）。色は css/journal.css の .jn-face-<key> で --mf として指定する。
//   .bg 顔の地 / .ln インクの線 / .ink インクの塗り / .ck ほっぺ / .hl 目のハイライト / .tg 舌 / .tr 涙
const HAPPY_EYES = '<path class="ln" d="M13 21q3.5-5 7 0M28 21q3.5-5 7 0"/>';
const CHEEKS = '<circle class="ck" cx="11.5" cy="28" r="3"/><circle class="ck" cx="36.5" cy="28" r="3"/>';
const MOODS = [
  { key: 'best', label: '最高', art: HAPPY_EYES + CHEEKS + '<path class="ink" d="M14 27h20q-1 11-10 11t-10-11z"/>' },
  { key: 'fun', label: '楽しい', art: '<circle class="ink" cx="17" cy="21" r="2.6"/><circle class="ink" cx="31" cy="21" r="2.6"/>' + CHEEKS + '<path class="ln" d="M15 28q9 9 18 0"/>' },
  { key: 'relax', label: 'のんびり', art: '<path class="ln" d="M13 22q3.5 3.5 7 0M28 22q3.5 3.5 7 0"/>' + CHEEKS + '<path class="ln" d="M19 31q5 3.5 10 0"/>' },
  { key: 'yum', label: 'おいしい', art: HAPPY_EYES + '<path class="tg" d="M23 31.6q-.5 6.4 4 6.4t4-8.2"/><path class="ln" d="M15 28q9 8 18 0"/>' },
  { key: 'wow', label: '感動', art: '<path class="ln" d="M12 13.5l5-2.5M36 13.5l-5-2.5"/><circle class="ink" cx="17" cy="21" r="4.2"/><circle class="ink" cx="31" cy="21" r="4.2"/><circle class="hl" cx="18.4" cy="19.5" r="1.5"/><circle class="hl" cx="32.4" cy="19.5" r="1.5"/><ellipse class="ink" cx="24" cy="33" rx="4" ry="4.8"/>' },
  { key: 'tired', label: 'つかれた', art: '<path class="ln" d="M13 21h7M28 21h7M14.5 21q2 3 4 0M29.5 21q2 3 4 0"/><path class="ln" d="M18 33q3-2.4 6 0t6 0"/>' },
  { key: 'sad', label: 'かなしい', art: '<path class="ln" d="M12.5 17l6-3M35.5 17l-6-3"/><circle class="ink" cx="17" cy="22" r="2.4"/><circle class="ink" cx="31" cy="22" r="2.4"/><path class="tr" d="M34 27q-3 4.2 0 6q3-1.8 0-6z"/><path class="ln" d="M17 35q7-6 14 0"/>' },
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
  tpl.innerHTML = `<svg class="jn-face jn-face-${m.key}" viewBox="0 0 48 48" width="${size}" height="${size}" aria-hidden="true" focusable="false"><circle class="bg" cx="24" cy="24" r="20"/>${m.art}</svg>`;
  return tpl.content.firstChild;
}
/** カード用の小さな気分表示（顔 + ラベル） */
function moodTag(v) {
  const m = MOOD_BY_KEY.get(moodKey(v));
  return m ? h('span.jn-mood-tag', { title: `気分: ${m.label}` }, moodFace(m.key, 24), h('span', m.label)) : null;
}

const ACCEPT = 'image/*,video/*';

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
      if (ok.length < files.length) toast('写真・動画以外のファイルは追加できません');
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
        h('button.jn-thumb-x', { type: 'button', 'aria-label': '取り除く', onclick: () => api.remove(it) }, icon('close', 14)),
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
  const el = h('div.jn-moods', { role: 'group', 'aria-label': '気分' }, btns);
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
    role: 'dialog', 'aria-modal': 'true', 'aria-label': '写真・動画の表示',
    onclick: (e) => { if (e.target === overlay || e.target === stage) close(); },
    ontouchstart: (e) => { tx = e.touches.length === 1 ? e.touches[0].clientX : null; },
    ontouchend: (e) => {
      if (tx == null) return;
      const dx = e.changedTouches[0].clientX - tx; tx = null;
      if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
    },
  },
    h('div.jn-lb-top', counter, h('button.jn-lb-btn', { 'aria-label': '閉じる', onclick: close }, icon('close', 22))),
    stage,
    multi ? h('button.jn-lb-btn.jn-lb-prev', { 'aria-label': '前へ', onclick: () => go(-1) }, icon('back', 26)) : null,
    multi ? h('button.jn-lb-btn.jn-lb-next', { 'aria-label': '次へ', onclick: () => go(1) }, icon('back', 26)) : null,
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
    type: 'button', 'aria-label': m.type === 'video' ? '動画を再生' : '写真を拡大',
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
          type: 'button', 'aria-label': 'この記録から外す',
          onclick: () => { keepIds = keepIds.filter((x) => x !== m.id); drawMedia(); },
        }, icon('close', 14)),
      )),
      ...pending.render(),
      h('button.jn-thumb.jn-add', { type: 'button', 'aria-label': '写真・動画を追加', onclick: async () => pending.add(await pickFiles({ accept: ACCEPT })) }, icon('plus', 22)),
    );
  };
  drawMedia();

  const text = h('textarea', { rows: 4, value: entry.text || '', placeholder: 'いまどうしてる？' });
  const place = h('input', { value: entry.place || '', placeholder: '場所' });
  const when = h('input', { type: 'datetime-local', value: toLocalInput(entry.datetime) });
  const mood = moodPicker(entry.mood);

  const form = h('div.form.jn-edit',
    field('本文', text),
    h('div.row', field('場所', place), field('日時', when)),
    field('気分', mood.el),
    h('div.field', h('span.field-label', '写真・動画'), mediaBox,
      h('small.hint', 'この記録から外しても、写真・動画はアルバムに残ります。')),
  );
  enableDrop(form, (files) => pending.add(files));

  modal({
    title: '記録を編集', content: form,
    onClose: () => pending.clear(),
    actions: [
      {
        label: '削除', danger: true, onClick: async (close) => {
          if (!(await confirmDialog('この記録を削除しますか？ 添付した写真・動画は削除されず、アルバムに残ります。'))) return false;
          await db.delete('entries', entry.id);
          close(); toast('記録を削除しました'); onDone();
        },
      },
      { label: 'キャンセル' },
      {
        label: '保存', primary: true, onClick: async () => {
          if (!text.value.trim() && !place.value.trim() && !keepIds.length && !pending.size) {
            toast('本文・場所・写真のいずれかを入力してください'); return false;
          }
          let added = [];
          if (pending.size) added = await addMediaFiles(tripId, pending.files);
          await db.put('entries', {
            ...entry,
            text: text.value.trim(), place: place.value.trim(), mood: mood.value,
            datetime: fromLocalInput(when.value),
            mediaIds: [...keepIds, ...added.map((m) => m.id)],
          });
          toast('保存しました'); onDone();
        },
      },
    ],
  });
}

// ---------------- ビュー本体 ----------------
export default {
  id: 'journal',
  title: '記録',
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
    const pending = createPending(() => {
      previews.replaceChildren(...pending.render());
      previews.hidden = !pending.size;
    });
    previews.hidden = true;

    const text = h('textarea.jn-text', {
      rows: 3, placeholder: 'いまどうしてる？', 'aria-label': '本文',
      onkeydown: (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); post(); } },
    });
    const place = h('input', { placeholder: '場所（例: 清水寺）', 'aria-label': '場所' });
    const when = h('input', { type: 'datetime-local', value: toLocalInput(), 'aria-label': '日時' });
    const mood = moodPicker();
    const postBtn = h('button.btn.primary.jn-post', { type: 'button', onclick: () => post() }, icon('plus', 16), h('span', '記録を追加'));
    const attachBtn = h('button.btn.jn-attach', {
      type: 'button', onclick: async () => pending.add(await pickFiles({ accept: ACCEPT })),
    }, icon('upload', 16), h('span', '写真・動画'));

    let posting = false;
    async function post() {
      if (posting) return;
      if (!text.value.trim() && !place.value.trim() && !pending.size) {
        toast('本文・場所・写真のいずれかを入力してください'); text.focus(); return;
      }
      posting = true; postBtn.disabled = true; postBtn.lastChild.textContent = '保存中…';
      try {
        const added = pending.size ? await addMediaFiles(tripId, pending.files) : [];
        const entry = await db.put('entries', {
          tripId, datetime: fromLocalInput(when.value),
          text: text.value.trim(), place: place.value.trim(), mood: mood.value,
          mediaIds: added.map((m) => m.id), createdAt: new Date().toISOString(),
        });
        text.value = ''; place.value = ''; mood.value = ''; pending.clear();
        when.value = toLocalInput();
        if (filter !== 'all' && filter !== groupKey(ymd(entry.datetime))) filter = 'all';
        toast(added.length ? `記録しました（写真・動画 ${added.length} 件はアルバムにも追加）` : '記録しました');
        await refresh();
      } catch (e) {
        console.error(e); toast('保存に失敗しました: ' + e.message);
      } finally {
        posting = false; postBtn.disabled = false; postBtn.lastChild.textContent = '記録を追加';
      }
    }

    const composer = h('section.card.jn-composer', { 'aria-label': '記録を追加' },
      text,
      h('div.jn-meta',
        h('label.jn-inline', icon('map', 16), place),
        h('label.jn-inline.jn-when', when),
      ),
      mood.el,
      previews,
      h('div.jn-actions',
        attachBtn,
        h('small.jn-tip.muted', 'ドロップ・貼り付けでも追加できます'),
        postBtn,
      ),
      h('div.jn-dropmsg', icon('upload', 28), h('span', 'ここにドロップして追加')),
    );
    enableDrop(composer, (files) => pending.add(files));

    // 貼り付け（モーダル表示中は無視）
    const onPaste = (e) => {
      if (document.querySelector('.overlay, .jn-lightbox')) return;
      const files = [...(e.clipboardData?.files || [])].filter(isMediaFile);
      if (!files.length) return;
      e.preventDefault();
      const n = pending.add(files);
      if (n) toast(`${n} 件の画像を追加しました`);
    };
    document.addEventListener('paste', onPaste);

    // ---- タイムライン ----
    const chips = h('div.jn-chips', { role: 'tablist', 'aria-label': '日で絞り込み' });
    const timeline = h('div.jn-timeline');
    root.append(composer, chips, timeline);

    // 旅程の前後は「出発前」「帰ったあと」にまとめる
    const first = days[0] || null;
    const last = days.at(-1) || null;
    const groupKey = (d) => (first && d < first ? 'before' : last && d > last ? 'after' : d);
    const isOutside = (k) => k === 'before' || k === 'after';
    const groupLabel = (k, short = false) => {
      if (k === 'before') return '出発前';
      if (k === 'after') return '帰ったあと';
      const i = dayIndex(k);
      if (i >= 0) return short ? `${i + 1}日目` : `${i + 1}日目 ${fmtDate(k)}`;
      return fmtDate(k) + (!short && k.slice(0, 4) !== String(new Date().getFullYear()) ? ` ${k.slice(0, 4)}` : '');
    };
    const keyOrder = (k) => (k === 'before' ? '0' : k === 'after' ? '2' : '1' + k);

    async function refresh() {
      const token = ++renderToken;
      const [entries, media] = await Promise.all([db.byTrip('entries', tripId), db.byTrip('media', tripId)]);
      if (!alive || token !== renderToken) return;
      const mediaById = new Map(media.map((m) => [m.id, m]));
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
        chip('all', '全て', entries.length),
        ...chipKeys.map((k) => chip(k, groupLabel(k, true), groups.get(k)?.length || 0)),
      );
      chips.hidden = !entries.length;

      if (!entries.length) {
        timeline.replaceChildren(empty('journal', 'まだ記録がありません',
          '旅の途中の「いま」を残しましょう。添付した写真・動画はアルバムにも追加されます。',
          h('button.btn', { type: 'button', onclick: () => { composer.scrollIntoView({ block: 'center', behavior: 'smooth' }); text.focus({ preventScroll: true }); } },
            icon('edit', 16), '最初の記録を書く')));
        return;
      }

      const shown = [...groups.keys()].sort((a, b) => keyOrder(a).localeCompare(keyOrder(b)))
        .filter((k) => filter === 'all' || k === filter);
      if (!shown.length) {
        timeline.replaceChildren(h('div.jn-none.muted', `${groupLabel(filter)} の記録はまだありません。`));
        return;
      }

      timeline.replaceChildren(...shown.map((k) => h('section.jn-day',
        h('h3.jn-day-head', h('span', groupLabel(k)), h('small.muted', `${groups.get(k).length}件`)),
        h('ol.jn-list', groups.get(k).map((e) => entryCard(e, mediaById, isOutside(k)))),
      )));
    }

    function entryCard(e, mediaById, withDate) {
      const list = (e.mediaIds || []).map((id) => mediaById.get(id)).filter(Boolean);
      return h('li.jn-entry',
        h('div.jn-dot'),
        h('article.card.jn-card',
          h('div.jn-card-head',
            h('time.jn-time', { dateTime: e.datetime }, (withDate ? fmtDate(ymd(e.datetime)) + ' ' : '') + hhmm(e.datetime)),
            moodTag(e.mood),
            h('button.icon-btn.jn-edit-btn', { type: 'button', 'aria-label': '編集', onclick: () => openEditor(e, mediaById, tripId, refresh) }, icon('edit', 16)),
          ),
          e.place ? h('a.jn-place', { href: mapsURL(e.place), target: '_blank', rel: 'noopener noreferrer', title: 'Google マップで開く' },
            icon('map', 14), h('span', e.place)) : null,
          e.text ? h('p.jn-body', e.text) : null,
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
