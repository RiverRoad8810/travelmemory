// スライドショー: 作成・編集（写真選択・並べ替え・設定）/ フルスクリーン再生
// ルート: #/trip/:id/slideshow/new（新規）, #/trip/:id/slideshow/:showId（編集）。
// 一覧と再生の入口は「作品」タブ（works.js）。素の #/trip/:id/slideshow は作品タブへ転送する。
import { db, mediaURL } from '../db.js';
import { h, icon, toast, confirmDialog, pickFiles, field, fmtDate, ymd, tripDays, fmtDuration } from '../ui.js';
import { t as tr } from '../i18n.js';
import { isNative, platform } from '../native.js';

// iPhone アプリ（WKWebView）で要素の全画面 API を呼ぶと WebKit の全画面処理がアプリごと落とす（iOS 27 の TestFlight クラッシュログで確認）。
// アプリでは画面いっぱいに出ているので全画面 API は使わない。
const fsUsable = () => !(isNative() && platform() === 'ios') && !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);

const DEFAULTS = {
  duration: 5, transition: 'fade', caption: true, date: true, titleCard: true,
  loop: false, shuffle: false, includeVideo: true, bgmBlob: null, bgmName: '',
};
const TRANSITIONS = [['fade', tr('フェード')], ['slide', tr('スライド')], ['zoom', tr('ズーム（Ken Burns）')], ['random', tr('ランダム')]];
const VIDEO_CAP = 30;      // 動画は最長 30 秒で次へ
const TITLE_SEC = 4.5;     // タイトルカードの表示秒数
const T_MS = 1100;         // トランジション時間
const BGM_VOL = 0.8;

const takenKey = (m) => m.takenAt || m.createdAt || '';
const byTaken = (a, b) => takenKey(a).localeCompare(takenKey(b));
const pad = (n) => String(n).padStart(2, '0');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function shuffleArr(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function slideSec(m, s) {
  if (m.type === 'video') return Math.min(m.duration || VIDEO_CAP, VIDEO_CAP);
  return s.duration;
}
function estimate(list, s) {
  return list.reduce((t, m) => t + slideSec(m, s), 0) + (s.titleCard ? TITLE_SEC : 0);
}
function jpDate(iso) {
  return fmtDate(iso, 'long');
}
function dotRange(trip) {
  if (!trip.startDate) return '';
  const [y1, m1, d1] = trip.startDate.split('-');
  const end = trip.endDate || trip.startDate;
  if (end === trip.startDate) return `${y1}.${m1}.${d1}`;
  const [y2, m2, d2] = end.split('-');
  return `${y1}.${m1}.${d1} — ${y2 !== y1 ? y2 + '.' : ''}${m2}.${d2}`;
}

export default {
  id: 'slideshow',
  title: tr('スライドショー'),
  icon: 'slideshow',

  async render(root, ctx) {
    const { trip, tripId } = ctx;
    let media = [];
    let shows = [];
    let disposed = false;
    const worksHash = `#/trip/${tripId}/works`;
    let player = null;
    let editorCleanup = null;

    async function load() {
      media = (await db.byTrip('media', tripId)).sort(byTaken);
      shows = (await db.byTrip('shows', tripId)).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    }
    const mediaMap = () => new Map(media.map((m) => [m.id, m]));

    function play(show) {
      player?.destroy();
      player = createPlayer({ trip, show, map: mediaMap(), onClose: () => { player = null; } });
    }

    // ================= 作成 / 編集 =================
    function renderEditor(show) {
      editorCleanup?.(); editorCleanup = null;
      const map = mediaMap();
      const state = {
        id: show?.id,
        title: show?.title || tr('スライドショー {n}', { n: shows.length + 1 }),
        mediaIds: (show?.mediaIds || []).filter((id) => map.has(id)),
        settings: { ...DEFAULTS, ...(show?.settings || {}) },
        createdAt: show?.createdAt,
      };
      const S = state.settings;
      const snap = () => JSON.stringify({ t: state.title, m: state.mediaIds, s: { ...S, bgmBlob: !!S.bgmBlob } });
      const initial = snap();
      const initialBlob = S.bgmBlob;
      const isDirty = () => snap() !== initial || S.bgmBlob !== initialBlob;

      const pool = () => media.filter((m) => S.includeVideo || m.type === 'image');
      const selected = () => state.mediaIds.map((id) => map.get(id)).filter(Boolean);

      // ---- BGM 試聴 ----
      let previewAudio = null; let previewURL = null;
      const stopPreview = () => {
        if (previewAudio) { previewAudio.pause(); previewAudio.removeAttribute('src'); previewAudio.load(); previewAudio = null; }
        if (previewURL) { URL.revokeObjectURL(previewURL); previewURL = null; }
      };
      editorCleanup = stopPreview;

      // ---- 写真ピッカー ----
      const tiles = new Map();
      const pickerGrid = h('div.ss-picker');
      const days = tripDays(trip);
      const dayLabel = (d) => { const n = days.indexOf(d); return (n >= 0 ? `DAY ${n + 1} · ` : '') + fmtDate(d); };

      function toggle(id) {
        const i = state.mediaIds.indexOf(id);
        if (i >= 0) state.mediaIds.splice(i, 1); else state.mediaIds.push(id);
        refresh();
      }
      function setSelection(ids) { state.mediaIds = ids; refresh(); }

      function buildPicker() {
        tiles.clear();
        const groups = new Map();
        for (const m of pool()) {
          const d = ymd(takenKey(m));
          if (!groups.has(d)) groups.set(d, []);
          groups.get(d).push(m);
        }
        pickerGrid.replaceChildren(...[...groups].map(([d, list]) => {
          const btn = h('button.btn.small.ss-day-toggle', {
            onclick: () => {
              const all = list.every((m) => state.mediaIds.includes(m.id));
              if (all) setSelection(state.mediaIds.filter((id) => !list.some((m) => m.id === id)));
              else setSelection([...state.mediaIds, ...list.filter((m) => !state.mediaIds.includes(m.id)).map((m) => m.id)]);
            },
          });
          btn._list = list;
          return h('section.ss-day',
            h('div.ss-day-head', h('span', dayLabel(d)), h('small.muted', tr('{n}件', { n: list.length })), btn),
            h('div.ss-tiles', list.map((m) => {
              const tile = h('button.ss-tile', { type: 'button', onclick: () => toggle(m.id), title: m.caption || m.name || '' },
                h('img', { src: mediaURL(m, 'thumb'), alt: m.caption || '', loading: 'lazy', draggable: false }),
                m.type === 'video' ? h('span.ss-tile-video', icon('vlog', 11), fmtDuration(m.duration)) : null,
                m.favorite ? h('span.ss-tile-fav', icon('heart', 12)) : null,
                h('span.ss-tile-num'),
              );
              tiles.set(m.id, tile);
              return tile;
            })),
          );
        }));
      }

      // ---- 再生順リスト ----
      const orderList = h('ol.ss-order');
      const orderCount = h('span.chip.accent');
      const totalLen = h('span.muted.ss-total');
      const saveCount = h('span.ss-savebar-count');
      let dragFrom = -1;

      function move(from, to) {
        if (to < 0 || to >= state.mediaIds.length || from === to) return;
        const [x] = state.mediaIds.splice(from, 1);
        state.mediaIds.splice(to, 0, x);
        refresh();
        orderList.children[to]?.querySelector(from > to ? '.ss-up' : '.ss-down')?.focus();
      }

      function buildOrder() {
        const list = selected();
        if (!list.length) {
          orderList.replaceChildren(h('li.ss-order-empty', tr('左の写真をタップして追加してください。')));
          return;
        }
        orderList.replaceChildren(...list.map((m, i) => {
          const li = h('li.ss-row', {
            draggable: true,
            ondragstart: (e) => { dragFrom = i; li.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); },
            ondragend: () => { dragFrom = -1; orderList.querySelectorAll('.ss-row').forEach((r) => r.classList.remove('dragging', 'drop-before', 'drop-after')); },
            ondragover: (e) => {
              if (dragFrom < 0) return;
              e.preventDefault();
              const r = li.getBoundingClientRect();
              const before = e.clientY < r.top + r.height / 2;
              li.classList.toggle('drop-before', before); li.classList.toggle('drop-after', !before);
            },
            ondragleave: () => li.classList.remove('drop-before', 'drop-after'),
            ondrop: (e) => {
              e.preventDefault();
              if (dragFrom < 0) return;
              const r = li.getBoundingClientRect();
              let to = e.clientY < r.top + r.height / 2 ? i : i + 1;
              if (dragFrom < to) to--;
              const from = dragFrom; dragFrom = -1;
              move(from, to);
            },
          },
          h('span.ss-grip', { 'aria-hidden': 'true' }, icon('menu', 14)),
          h('span.ss-idx', String(i + 1)),
          h('img', { src: mediaURL(m, 'thumb'), alt: '', draggable: false }),
          h('div.ss-row-text',
            h('span', m.caption || m.name || (m.type === 'video' ? tr('動画@@種類') : tr('写真@@種類'))),
            h('small.muted', [jpDate(takenKey(m)), m.type === 'video' ? tr('動画 {len}', { len: fmtDuration(slideSec(m, S)) }) : ''].filter(Boolean).join(' · ')),
          ),
          h('div.ss-row-btns',
            h('button.icon-btn.ss-up', { 'aria-label': tr('上へ'), disabled: i === 0, onclick: () => move(i, i - 1) }, icon('up', 16)),
            h('button.icon-btn.ss-down', { 'aria-label': tr('下へ'), disabled: i === list.length - 1, onclick: () => move(i, i + 1) }, icon('down', 16)),
            h('button.icon-btn', { 'aria-label': tr('外す'), onclick: () => toggle(m.id) }, icon('close', 16)),
          ),
          );
          return li;
        }));
      }

      function refresh() {
        // ピッカーの番号・日ごとボタン
        const pos = new Map(state.mediaIds.map((id, i) => [id, i + 1]));
        for (const [id, tile] of tiles) {
          const n = pos.get(id);
          tile.classList.toggle('on', !!n);
          tile.querySelector('.ss-tile-num').textContent = n ? String(n) : '';
          tile.setAttribute('aria-pressed', n ? 'true' : 'false');
        }
        pickerGrid.querySelectorAll('.ss-day-toggle').forEach((b) => {
          const all = b._list.every((m) => pos.has(m.id));
          b.textContent = all ? tr('この日を外す') : tr('この日を選択');
        });
        buildOrder();
        const list = selected();
        orderCount.textContent = tr('{n}件', { n: list.length });
        totalLen.textContent = list.length ? tr('約 {len}', { len: fmtDuration(estimate(list, S)) }) : '';
        saveCount.textContent = list.length ? tr('{n}件 · 約 {len}', { n: list.length, len: fmtDuration(estimate(list, S)) }) : tr('写真を選んでください');
        favBtn.disabled = !pool().some((m) => m.favorite);
      }

      // ---- クイック選択 ----
      const favBtn = h('button.btn.small', { onclick: () => setSelection(pool().filter((m) => m.favorite).map((m) => m.id)) }, icon('heart', 14), tr('お気に入りのみ'));
      const daySel = h('select.ss-daysel', {
        onchange: () => {
          const d = daySel.value; daySel.value = '';
          if (!d) return;
          const ids = pool().filter((m) => ymd(takenKey(m)) === d).map((m) => m.id);
          setSelection(ids);
          toast(tr('{day} の {n}件を選択しました', { day: dayLabel(d), n: ids.length }));
        },
      });
      const fillDaySel = () => {
        const ds = [...new Set(pool().map((m) => ymd(takenKey(m))))];
        daySel.replaceChildren(h('option', { value: '' }, tr('日ごと…')), ...ds.map((d) => h('option', { value: d }, dayLabel(d))));
      };
      fillDaySel();

      const quick = h('div.ss-quick',
        h('button.btn.small', { onclick: () => setSelection(pool().map((m) => m.id)) }, icon('check', 14), tr('全て')),
        favBtn,
        daySel,
        h('button.btn.small', { onclick: () => setSelection([]) }, tr('選択解除')),
      );

      // ---- 設定 ----
      const durOut = h('output.ss-dur-out', tr('{n}秒', { n: S.duration }));
      const durRange = h('input', {
        type: 'range', min: 2, max: 10, step: 1, value: S.duration,
        oninput: () => { S.duration = Number(durRange.value); durOut.textContent = tr('{n}秒', { n: S.duration }); refresh(); },
      });
      const seg = h('div.ss-seg', { role: 'radiogroup', 'aria-label': tr('トランジション') }, TRANSITIONS.map(([v, label]) =>
        h('button.ss-seg-btn' + (S.transition === v ? '.on' : ''), {
          type: 'button', role: 'radio', 'aria-checked': S.transition === v ? 'true' : 'false',
          onclick: (e) => {
            S.transition = v;
            seg.querySelectorAll('.ss-seg-btn').forEach((b) => { b.classList.remove('on'); b.setAttribute('aria-checked', 'false'); });
            e.currentTarget.classList.add('on'); e.currentTarget.setAttribute('aria-checked', 'true');
          },
        }, label)));

      const sw = (key, label, hint, onchange) => h('label.ss-switch',
        h('span.ss-switch-text', h('span', label), hint ? h('small.muted', hint) : null),
        h('input', { type: 'checkbox', checked: !!S[key], onchange: (e) => { S[key] = e.target.checked; onchange?.(); refresh(); } }),
        h('span.ss-switch-ui', { 'aria-hidden': 'true' }),
      );

      const bgmBox = h('div.ss-bgm');
      function renderBgm() {
        stopPreview();
        if (!S.bgmBlob) {
          bgmBox.replaceChildren(
            h('button.btn', { onclick: chooseBgm }, icon('music', 16), tr('BGM を選ぶ')),
            h('small.hint', tr('端末内の音声ファイル（mp3 / m4a など）。フェードイン・アウトします。')),
          );
          return;
        }
        const pv = h('button.icon-btn', {
          'aria-label': tr('試聴'), title: tr('試聴'),
          onclick: () => {
            if (previewAudio) { stopPreview(); pv.replaceChildren(icon('play', 16)); return; }
            previewURL = URL.createObjectURL(S.bgmBlob);
            previewAudio = new Audio(previewURL);
            previewAudio.volume = BGM_VOL;
            previewAudio.onended = () => { stopPreview(); pv.replaceChildren(icon('play', 16)); };
            previewAudio.play().catch(() => toast(tr('この音声は再生できません')));
            pv.replaceChildren(icon('pause', 16));
          },
        }, icon('play', 16));
        bgmBox.replaceChildren(h('div.ss-bgm-file',
          h('span.ss-bgm-icon', icon('music', 16)),
          h('span.ss-bgm-name', S.bgmName || 'BGM'),
          pv,
          h('button.icon-btn', { 'aria-label': tr('BGM を変更'), title: tr('変更'), onclick: chooseBgm }, icon('edit', 16)),
          h('button.icon-btn', { 'aria-label': tr('BGM を外す'), title: tr('外す'), onclick: () => { S.bgmBlob = null; S.bgmName = ''; renderBgm(); } }, icon('trash', 16)),
        ));
      }
      async function chooseBgm() {
        const [f] = await pickFiles({ accept: 'audio/*', multiple: false });
        if (!f) return;
        if (f.type && !f.type.startsWith('audio')) { toast(tr('音声ファイルを選んでください')); return; }
        S.bgmBlob = f; S.bgmName = f.name.replace(/\.[^.]+$/, '');
        renderBgm();
      }
      renderBgm();

      const titleInput = h('input', { value: state.title, maxLength: 60, placeholder: tr('例: 京都 紅葉の3日間'), oninput: () => { state.title = titleInput.value; } });

      // ---- 保存・戻る ----
      const back = async () => {
        if (isDirty() && !(await confirmDialog(tr('変更を保存せずに作品へ戻りますか？'), { okLabel: tr('破棄して戻る') }))) return;
        ctx.navigate(worksHash);
      };
      const preview = () => {
        if (!state.mediaIds.length) { toast(tr('写真を選んでください')); return; }
        stopPreview(); renderBgm();
        play({ title: state.title, mediaIds: state.mediaIds, settings: S });
      };
      const save = async () => {
        if (!state.mediaIds.length) { toast(tr('写真を1枚以上選んでください')); return; }
        const obj = {
          id: state.id, tripId, title: state.title.trim() || tr('無題のスライドショー'),
          mediaIds: [...state.mediaIds], settings: { ...S },
          createdAt: state.createdAt || new Date().toISOString(),
        };
        try {
          await db.put('shows', obj);
        } catch (e) {
          console.error(e); toast(tr('保存に失敗しました')); return;
        }
        toast(tr('保存しました'));
        if (!disposed) location.replace(worksHash); // 戻るで編集画面に戻らないように
      };

      buildPicker();
      root.replaceChildren(
        h('div.section-head.ss-edit-head',
          h('button.btn.small.ss-back', { onclick: back }, icon('back', 14), tr('作品')),
          h('h2', show ? tr('スライドショーを編集') : tr('新しいスライドショー')),
          h('div.toolbar',
            h('button.btn', { onclick: preview }, icon('play', 16), tr('プレビュー')),
            h('button.btn.primary', { onclick: save }, icon('check', 16), tr('保存')),
          ),
        ),
        h('div.ss-editor',
          h('section.card.ss-pick-pane',
            h('div.ss-pane-head', h('h3', tr('写真を選ぶ')),
              h('label.ss-inline-check', h('input', {
                type: 'checkbox', checked: S.includeVideo,
                onchange: (e) => {
                  S.includeVideo = e.target.checked;
                  if (!S.includeVideo) state.mediaIds = state.mediaIds.filter((id) => map.get(id)?.type === 'image');
                  buildPicker(); fillDaySel(); refresh();
                },
              }), tr('動画も含める'))),
            quick,
            pickerGrid,
          ),
          h('div.ss-side',
            h('section.card',
              field(tr('タイトル'), titleInput),
            ),
            h('section.card',
              h('div.ss-pane-head', h('h3', tr('再生順')), orderCount, totalLen,
                h('button.btn.small.ss-sort', {
                  onclick: () => setSelection([...selected()].sort(byTaken).map((m) => m.id)),
                  title: tr('撮影日時の順に並べ替え'),
                }, tr('撮影順に並べる'))),
              h('p.hint.ss-order-hint', tr('ドラッグ、または上下ボタンで並べ替えできます。')),
              orderList,
            ),
            h('section.card.ss-settings',
              h('h3', tr('設定')),
              h('div.field', h('span.field-label', tr('1枚の表示秒数')), h('div.ss-range', durRange, durOut)),
              h('div.field', h('span.field-label', tr('トランジション')), seg),
              h('div.ss-switches',
                sw('caption', tr('キャプション表示'), tr('アルバムで付けた説明文')),
                sw('date', tr('日付表示'), tr('撮影日と DAY 番号')),
                sw('titleCard', tr('タイトルカード'), tr('最初に旅のタイトルと日程')),
                sw('loop', tr('ループ再生')),
                sw('shuffle', tr('シャッフル'), tr('再生のたびに順番をランダムに')),
              ),
              h('div.field', h('span.field-label', 'BGM'), bgmBox),
            ),
          ),
        ),
        h('div.ss-savebar',
          saveCount,
          h('button.btn', { onclick: preview }, icon('play', 16), tr('プレビュー')),
          h('button.btn.primary', { onclick: save }, tr('保存')),
        ),
      );
      refresh();
    }

    await load();
    const target = ctx.sub && ctx.sub !== 'new' ? shows.find((x) => x.id === ctx.sub) : null;
    if (!ctx.sub || !media.length || (ctx.sub !== 'new' && !target)) {
      if (ctx.sub && ctx.sub !== 'new' && media.length) toast(tr('スライドショーが見つかりません'));
      location.replace(worksHash);
      return () => {};
    }
    renderEditor(target || undefined);

    return () => {
      disposed = true;
      editorCleanup?.();
      player?.destroy();
      player = null;
    };
  },
};

// =====================================================================
// プレイヤー
// =====================================================================
/**
 * 保存済みスライドショーを全画面で再生（作品タブから使う）。
 * 全画面化はユーザー操作の中で呼ぶ必要があるので、素材は呼び出し側で読み込んで渡す。
 * 戻り値: { destroy, close } | null
 */
export function playShow({ trip, show, media, onClose }) {
  return createPlayer({ trip, show, map: new Map(media.map((m) => [m.id, m])), onClose });
}

function createPlayer({ trip, show, map, onClose }) {
  const s = { ...DEFAULTS, ...(show.settings || {}) };
  let list = (show.mediaIds || []).map((id) => map.get(id))
    .filter((m) => m && (m.type === 'image' || (m.type === 'video' && s.includeVideo !== false)));
  if (!list.length) { toast(tr('再生できる写真がありません')); return null; }
  if (s.shuffle) list = shuffleArr([...list]);
  const slides = list.map((m) => ({ kind: 'media', m }));
  if (s.titleCard) slides.unshift({ kind: 'title' });
  const days = tripDays(trip);

  let idx = 0, elapsed = 0, slideDur = 1, last = 0, raf = 0, token = 0;
  let playing = true, loading = false, ended = false, destroyed = false, closing = false;
  let cur = null;         // {layer, el, kb}
  let lastTrans = '';
  let idleTimer = 0, fadeTimer = 0;
  let preloaded = null;
  let fsEntered = false, ignoreFsExit = false;
  const timeouts = new Set();
  const later = (fn, ms) => { const t = setTimeout(() => { timeouts.delete(t); fn(); }, ms); timeouts.add(t); return t; };

  // ---- 画面用の画像（iPhone のメモリ対策） ----
  // 撮ったままの写真（1200 万画素など）を全画面でアニメーションさせると、iPhone ではメモリ不足でアプリごと落ちる。
  // 画面に合った大きさに縮めた画像と、ぼかし背景用の小さな画像（CSS の filter: blur を使わずに済む）を作って使う。
  const made = new Map();   // key -> Promise<url>
  const madeURLs = [];
  function makeImage(key, m, maxSide, quality) {
    if (made.has(key)) return made.get(key);
    const p = (async () => {
      const src = mediaURL(m, maxSide <= 64 ? 'thumb' : 'full');
      try {
        const img = new Image();
        img.src = src;
        await img.decode();
        const w0 = img.naturalWidth, h0 = img.naturalHeight;
        const k = Math.min(1, maxSide / Math.max(w0, h0));
        if (k >= 1 && maxSide > 64) return src;
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(w0 * k)); c.height = Math.max(1, Math.round(h0 * k));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', quality));
        c.width = c.height = 0;
        if (!blob) return src;
        const url = URL.createObjectURL(blob);
        if (destroyed) { URL.revokeObjectURL(url); return src; }
        madeURLs.push(url);
        return url;
      } catch { return src; }
    })();
    made.set(key, p);
    return p;
  }
  const screenSide = () => Math.min(2048, Math.ceil(Math.max(window.innerWidth, window.innerHeight) * Math.min(window.devicePixelRatio || 1, 2)));
  const screenURL = (m) => makeImage('s:' + m.id, m, screenSide(), 0.9);
  const softURL = (m) => makeImage('b:' + m.id, m, 8, 0.8);

  // ---- BGM ----
  let audio = null, bgmURL = null;
  if (s.bgmBlob) {
    bgmURL = URL.createObjectURL(s.bgmBlob);
    audio = new Audio(bgmURL);
    audio.loop = true; audio.volume = 0; audio.preload = 'auto';
  }
  function fadeAudio(to, ms) {
    if (!audio) return;
    clearInterval(fadeTimer);
    if (to > 0 && audio.paused) audio.play().catch(() => {});
    const from = audio.volume; const t0 = performance.now();
    fadeTimer = setInterval(() => {
      const p = Math.min(1, (performance.now() - t0) / ms);
      try { audio.volume = Math.max(0, Math.min(1, from + (to - from) * p)); } catch { /* iOS */ }
      if (p >= 1) { clearInterval(fadeTimer); if (to === 0) audio.pause(); }
    }, 40);
  }

  // ---- DOM ----
  const btn = (name, label, onclick, cls = '') => h('button.ss-btn' + cls, {
    type: 'button', 'aria-label': label, title: label, onclick,
    onmousedown: (e) => e.preventDefault(), // フォーカスさせない（Space の二重発火防止）
  }, icon(name, cls ? 26 : 20));

  const stage = h('div.ss-stage');
  const hit = h('div.ss-hit');
  const counter = h('span.ss-counter');
  const playBtn = btn('pause', tr('一時停止 (Space)'), () => togglePlay(), '.ss-btn-main');
  const fsBtn = btn('expand', tr('全画面'), () => toggleFs());
  const bar = h('div.ss-progress-bar');
  const flash = h('div.ss-flash');
  const endcard = h('div.ss-endcard',
    h('div.ss-end-inner',
      h('p.ss-end-kicker', trip.title),
      h('h2.ss-end-title', tr('おわり')),
      h('div.ss-end-actions',
        h('button.ss-pill', { onclick: () => restart() }, icon('play', 16), tr('もう一度')),
        h('button.ss-pill.ghost', { onclick: () => close() }, icon('close', 16), tr('閉じる')),
      ),
    ),
  );
  const overlay = h('div.ss-player', { role: 'dialog', 'aria-label': tr('スライドショー: {title}', { title: show.title || trip.title }), tabindex: -1 },
    stage, hit,
    h('div.ss-top',
      h('div.ss-top-title', h('strong', show.title || trip.title), counter),
      fsBtn,
      btn('close', tr('閉じる (Esc)'), () => close()),
    ),
    h('div.ss-bottom',
      h('div.ss-ctrls',
        btn('back', tr('前へ (←)'), () => prev()),
        playBtn,
        h('button.ss-btn', { type: 'button', 'aria-label': tr('次へ (→)'), title: tr('次へ (→)'), onclick: () => next(), onmousedown: (e) => e.preventDefault() },
          h('span.ss-flip', icon('back', 20))),
      ),
    ),
    h('div.ss-progress', bar),
    flash, endcard,
  );
  if (!fsUsable()) fsBtn.hidden = true;

  const prevOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  document.body.append(overlay);
  overlay.focus({ preventScroll: true });

  // ---- 全画面 ----
  function enterFs() {
    if (!fsUsable()) return;
    const fn = overlay.requestFullscreen || overlay.webkitRequestFullscreen;
    if (!fn) return;
    try {
      const p = fn.call(overlay);
      fsEntered = true;
      p?.catch?.(() => { fsEntered = false; });
    } catch { fsEntered = false; }
  }
  function fsEl() { return document.fullscreenElement || document.webkitFullscreenElement; }
  function toggleFs() {
    if (fsEl()) { ignoreFsExit = true; (document.exitFullscreen || document.webkitExitFullscreen)?.call(document)?.catch?.(() => {}); }
    else enterFs();
  }
  function onFs() {
    const on = !!fsEl();
    overlay.classList.toggle('is-fs', on);
    if (!on && fsEntered) {
      fsEntered = false;
      if (ignoreFsExit) { ignoreFsExit = false; return; }
      close(); // ブラウザの Esc で全画面を抜けた → 再生も終了
    }
    if (on) fsEntered = true;
  }
  document.addEventListener('fullscreenchange', onFs);
  document.addEventListener('webkitfullscreenchange', onFs);
  enterFs();

  // ---- コントロールの自動非表示 ----
  function poke() {
    overlay.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (playing && !ended && !destroyed) overlay.classList.add('idle'); }, 2500);
  }
  overlay.addEventListener('mousemove', poke);
  poke();

  // ---- タップ / スワイプ / クリック ----
  let px = 0, py = 0, pDown = false;
  hit.addEventListener('pointerdown', (e) => { pDown = true; px = e.clientX; py = e.clientY; });
  hit.addEventListener('pointerup', (e) => {
    if (!pDown) return; pDown = false;
    const dx = e.clientX - px, dy = e.clientY - py;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.2) { dx < 0 ? next() : prev(); poke(); return; }
    if (Math.abs(dx) > 10 || Math.abs(dy) > 10) return;
    if (e.pointerType === 'mouse') { togglePlay(); poke(); }
    else if (overlay.classList.contains('idle') || !playing) poke();
    else { clearTimeout(idleTimer); overlay.classList.add('idle'); }
  });
  hit.addEventListener('pointercancel', () => { pDown = false; });

  // ---- キーボード ----
  function onKey(e) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    switch (e.key) {
      case ' ': case 'Spacebar': case 'k': e.preventDefault(); ended ? restart() : togglePlay(); poke(); break;
      case 'ArrowRight': e.preventDefault(); if (!ended) next(); poke(); break;
      case 'ArrowLeft': e.preventDefault(); if (!ended) prev(); poke(); break;
      case 'Escape': e.preventDefault(); close(); break;
      case 'f': case 'F': e.preventDefault(); toggleFs(); break;
      default: return;
    }
    e.stopPropagation();
  }
  document.addEventListener('keydown', onKey, true);

  // ---- スライド生成 ----
  function shouldCover(m) {
    if (!m.width || !m.height) return false;
    const r = (m.width / m.height) / (window.innerWidth / window.innerHeight);
    return r > 0.82 && r < 1.22;
  }
  function dateParts(m) {
    const iso = takenKey(m);
    if (!iso) return null;
    const n = days.indexOf(ymd(iso));
    return { day: n >= 0 ? `DAY ${n + 1}` : '', text: jpDate(iso) };
  }

  async function buildLayer(slide) {
    if (slide.kind === 'title') {
      const cover = map.get(trip.coverMediaId) || list.find((m) => m.type === 'image');
      const bg = cover ? await screenURL(cover) : null;
      const layer = h('div.ss-layer.ss-titlecard',
        cover ? h('div.ss-frame', h('div.ss-title-bg', { style: { backgroundImage: `url("${bg}")` } })) : null,
        h('div.ss-title-inner',
          trip.destination ? h('p.ss-title-kicker', trip.destination) : null,
          h('h1.ss-title-main', trip.title),
          h('span.ss-title-rule'),
          trip.startDate ? h('p.ss-title-dates', dotRange(trip)) : null,
          show.title && show.title !== trip.title ? h('p.ss-title-sub', show.title) : null,
        ),
      );
      return { layer, el: null, frame: layer.querySelector('.ss-frame') };
    }
    const m = slide.m;
    const cover = shouldCover(m);
    let el;
    const soft = cover ? null : softURL(m);
    if (m.type === 'image') {
      preloaded = null;
      el = h('img.ss-media', { src: await screenURL(m), alt: m.caption || '', draggable: false });
      try { await Promise.race([el.decode(), wait(4000)]); } catch { /* 破損画像でも続行 */ }
    } else {
      el = h('video.ss-media', { src: mediaURL(m, 'full'), preload: 'auto' });
      el.playsInline = true; el.setAttribute('playsinline', '');
      el.muted = !!audio;   // BGM があれば動画は消音（BGM 優先）
      await Promise.race([new Promise((r) => { el.onloadeddata = r; el.onerror = r; }), wait(3000)]);
    }
    if (cover) el.classList.add('cover');
    const frame = h('div.ss-frame', el);
    const layer = h('div.ss-layer',
      cover ? null : h('div.ss-backdrop', { style: { backgroundImage: `url("${await soft}")` } }),
      frame,
    );
    const cap = s.caption && m.caption ? m.caption : '';
    const dp = s.date ? dateParts(m) : null;
    if (cap || dp) {
      layer.append(h('div.ss-shade'), h('div.ss-caption', h('div.ss-caption-in',
        dp ? h('p.ss-date', dp.day ? h('span.ss-dayno', dp.day) : null, h('span', dp.text)) : null,
        cap ? h('p.ss-caption-text', cap) : null,
      )));
    }
    return { layer, el, frame };
  }

  function chooseTrans(slide) {
    if (slide.kind === 'title') return 'fade';
    if (s.transition !== 'random') return s.transition;
    const opts = ['fade', 'slide', 'zoom'].filter((t) => t !== lastTrans);
    return opts[Math.floor(Math.random() * opts.length)];
  }

  const EASE = 'cubic-bezier(.45,.05,.25,1)';
  function animateIn(inL, outL, t, dir) {
    const o = { duration: T_MS, easing: EASE, fill: 'both' };
    let kin, kout;
    if (t === 'slide') {
      kin = [{ transform: `translateX(${dir * 100}%)` }, { transform: 'translateX(0)' }];
      kout = [{ transform: 'translateX(0)', opacity: 1 }, { transform: `translateX(${-dir * 35}%)`, opacity: 0.3 }];
    } else if (t === 'zoom') {
      kin = [{ opacity: 0, transform: 'scale(1.12)' }, { opacity: 1, transform: 'scale(1)' }];
      kout = [{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.96)' }];
    } else {
      kin = [{ opacity: 0 }, { opacity: 1 }];
      kout = [{ opacity: 1 }, { opacity: 0 }];
      o.duration = T_MS * 1.2; o.easing = 'ease-in-out';
    }
    inL.animate(kin, o);
    if (outL) {
      const a = outL.animate(kout, o);
      a.onfinish = () => removeLayer(outL);
      later(() => { if (outL.isConnected && outL !== cur?.layer) removeLayer(outL); }, o.duration + 400);
    }
  }
  function removeLayer(layer) {
    layer.querySelectorAll('video').forEach((v) => { v.pause(); v.removeAttribute('src'); v.load(); });
    layer.remove();
  }

  function kenBurns(frame, strong, ms) {
    const sc = strong ? 1.18 : 1.05;
    const zoomIn = Math.random() < 0.6;
    const r = () => (Math.random() * 2 - 1) * (strong ? 4 : 1.5);
    const a = `scale(${zoomIn ? 1 : sc}) translate(${r()}%, ${r()}%)`;
    const b = `scale(${zoomIn ? sc : 1}) translate(${r()}%, ${r()}%)`;
    const anim = frame.animate([{ transform: a }, { transform: b }], { duration: ms, easing: 'linear', fill: 'both' });
    if (!playing) anim.pause();
    return anim;
  }

  function preload(i) {
    const sl = slides[i];
    if (sl?.kind !== 'media' || sl.m.type !== 'image') return;
    // 次の 1 枚を先に縮めておく（作った画像はキャッシュされ、表示のときにそのまま使う）
    preloaded = screenURL(sl.m);
    if (!shouldCover(sl.m)) softURL(sl.m);
  }

  async function goTo(i, dir = 1) {
    const my = ++token;
    loading = true;
    idx = i;
    const slide = slides[i];
    updateCounter();
    const built = await buildLayer(slide);
    if (my !== token || destroyed) { built.layer.querySelectorAll('video').forEach((v) => v.removeAttribute('src')); return; }

    const old = cur;
    cur = built;
    // 連打時に溜まったレイヤーを掃除（直前の 1 枚だけ残す）
    for (const c of [...stage.children]) if (c !== old?.layer) removeLayer(c);
    if (old?.el?.tagName === 'VIDEO') old.el.pause();
    stage.append(built.layer);

    const t = chooseTrans(slide);
    lastTrans = t;
    animateIn(built.layer, old?.layer, t, dir);

    if (slide.kind === 'title') slideDur = TITLE_SEC * 1000;
    else slideDur = slideSec(slide.m, s) * 1000;

    if (built.frame && built.el?.tagName !== 'VIDEO') {
      built.kb = kenBurns(built.frame, t === 'zoom' || slide.kind === 'title', slideDur + T_MS * 1.5);
    }
    if (built.el?.tagName === 'VIDEO') {
      const v = built.el;
      if (!v.duration || !isFinite(v.duration)) slideDur = (slide.m.duration ? Math.min(slide.m.duration, VIDEO_CAP) : VIDEO_CAP) * 1000;
      else slideDur = Math.min(v.duration, VIDEO_CAP) * 1000;
      v.onended = () => { if (my === token && playing) next(); };
      v.onerror = () => { if (my === token) later(() => { if (my === token && playing) next(); }, 1200); };
      if (playing) playVideo(v);
    }
    elapsed = 0;
    loading = false;
    preload((i + 1) % slides.length);
  }

  function playVideo(v) {
    const p = v.play();
    p?.catch?.(() => { if (!v.muted) { v.muted = true; v.play().catch(() => {}); } });
  }

  function next() {
    if (ended || destroyed) return;
    if (idx + 1 < slides.length) goTo(idx + 1, 1);
    else if (s.loop) goTo(0, 1);
    else finish();
  }
  function prev() {
    if (ended || destroyed) return;
    if (idx > 0) goTo(idx - 1, -1);
    else if (s.loop) goTo(slides.length - 1, -1);
    else goTo(0, -1);
  }

  function setPlaying(on) {
    playing = on;
    playBtn.replaceChildren(icon(on ? 'pause' : 'play', 26));
    playBtn.setAttribute('aria-label', on ? tr('一時停止 (Space)') : tr('再生 (Space)'));
    playBtn.title = playBtn.getAttribute('aria-label');
    overlay.classList.toggle('paused', !on);
    const v = cur?.el?.tagName === 'VIDEO' ? cur.el : null;
    if (on) { v && playVideo(v); cur?.kb?.play(); fadeAudio(BGM_VOL, 600); }
    else { v?.pause(); cur?.kb?.pause(); fadeAudio(0, 400); }
  }
  function togglePlay() {
    if (ended) return;
    setPlaying(!playing);
    flash.replaceChildren(icon(playing ? 'play' : 'pause', 34));
    flash.classList.remove('go'); void flash.offsetWidth; flash.classList.add('go');
    if (playing) poke(); else { clearTimeout(idleTimer); overlay.classList.remove('idle'); }
  }

  function finish() {
    ended = true;
    playing = false;
    overlay.classList.add('ended');
    overlay.classList.remove('idle');
    clearTimeout(idleTimer);
    cur?.kb?.pause();
    fadeAudio(0, 2000);
    bar.style.transform = 'scaleX(1)';
  }
  function restart() {
    ended = false;
    overlay.classList.remove('ended');
    if (audio) { try { audio.currentTime = 0; } catch { /* noop */ } }
    if (s.shuffle) {
      const head = slides[0].kind === 'title' ? [slides.shift()] : [];
      shuffleArr(slides); slides.unshift(...head);
    }
    setPlaying(true);
    poke();
    goTo(0, 1);
  }

  function updateCounter() {
    const nMedia = slides.filter((x) => x.kind === 'media').length;
    const pos = slides.slice(0, idx + 1).filter((x) => x.kind === 'media').length;
    counter.textContent = pos ? `${pos} / ${nMedia}` : `— / ${nMedia}`;
  }

  function tick() {
    const ts = performance.now();
    const dt = last ? Math.min(ts - last, 1500) : 0;
    last = ts;
    if (ended) return;
    if (playing && !loading) {
      const v = cur?.el?.tagName === 'VIDEO' ? cur.el : null;
      if (v) elapsed = v.currentTime * 1000; else elapsed += dt;
      if (elapsed >= slideDur) { elapsed = slideDur; next(); }
    }
    const p = (idx + Math.min(1, elapsed / slideDur)) / slides.length;
    bar.style.transform = `scaleX(${p})`;
  }

  function close() {
    if (closing || destroyed) return;
    closing = true;
    overlay.classList.add('closing');
    fadeAudio(0, 350);
    later(destroy, 380);
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    token++;
    clearInterval(raf);
    clearTimeout(idleTimer);
    clearInterval(fadeTimer);
    for (const t of timeouts) clearTimeout(t);
    timeouts.clear();
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('fullscreenchange', onFs);
    document.removeEventListener('webkitfullscreenchange', onFs);
    if (fsEl() === overlay) (document.exitFullscreen || document.webkitExitFullscreen)?.call(document)?.catch?.(() => {});
    overlay.querySelectorAll('video').forEach((v) => { v.pause(); v.removeAttribute('src'); v.load(); });
    if (audio) { audio.pause(); audio.removeAttribute('src'); audio.load(); audio = null; }
    if (bgmURL) { URL.revokeObjectURL(bgmURL); bgmURL = null; }
    preloaded = null;
    overlay.remove();
    // 縮めた画像は表示が消えてから解放する
    setTimeout(() => { madeURLs.forEach((u) => URL.revokeObjectURL(u)); madeURLs.length = 0; made.clear(); }, 0);
    document.body.style.overflow = prevOverflow;
    onClose?.();
  }

  // 開始
  setPlaying(true);
  if (audio) fadeAudio(BGM_VOL, 2500);
  raf = setInterval(tick, 40);
  goTo(0, 1);

  return { destroy, close };
}
