// スライドショー: 作成（写真選択・並べ替え・設定）/ 保存一覧 / フルスクリーン再生
import { db, mediaURL, onChange } from '../db.js';
import { h, icon, toast, confirmDialog, empty, pickFiles, field, fmtDate, ymd, tripDays, fmtDuration, WEEK } from '../ui.js';

const DEFAULTS = {
  duration: 5, transition: 'fade', caption: true, date: true, titleCard: true,
  loop: false, shuffle: false, includeVideo: true, bgmBlob: null, bgmName: '',
};
const TRANSITIONS = [['fade', 'フェード'], ['slide', 'スライド'], ['zoom', 'ズーム（Ken Burns）'], ['random', 'ランダム']];
const TRANS_LABEL = Object.fromEntries(TRANSITIONS);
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
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日（${WEEK[d.getDay()]}）`;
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
  title: 'スライドショー',
  icon: 'slideshow',

  async render(root, ctx) {
    const { trip, tripId } = ctx;
    let media = [];
    let shows = [];
    let mode = 'list';
    let disposed = false;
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

    // ================= 一覧 =================
    function renderList() {
      mode = 'list';
      editorCleanup?.(); editorCleanup = null;
      const map = mediaMap();

      if (!media.length) {
        root.replaceChildren(
          h('div.section-head', h('h2', 'スライドショー')),
          empty('album', '写真がまだありません', 'アルバムに写真や動画を追加すると、思い出のスライドショーを作れます。',
            h('button.btn.primary', { onclick: () => ctx.navigate(`#/trip/${tripId}/album`) }, icon('album'), 'アルバムへ')),
        );
        return;
      }

      const quickPlay = () => play({ title: trip.title, mediaIds: media.map((m) => m.id), settings: { ...DEFAULTS } });
      const head = h('div.section-head',
        h('h2', 'スライドショー'),
        h('div.toolbar',
          h('button.btn', { onclick: quickPlay }, icon('play'), 'すべて再生'),
          h('button.btn.primary', { onclick: () => renderEditor() }, icon('plus'), '新規作成'),
        ),
      );

      if (!shows.length) {
        const cover = media.find((m) => m.id === trip.coverMediaId) || media.find((m) => m.type === 'image') || media[0];
        root.replaceChildren(head, h('div.ss-intro',
          h('div.ss-intro-art', { style: { backgroundImage: `url("${mediaURL(cover, 'thumb')}")` } }),
          h('div.ss-intro-body',
            h('h3', '旅の思い出を、映画のように。'),
            h('p.muted', `${media.length}件の写真・動画から、BGM とトランジション付きのスライドショーを作れます。`),
            h('div.toolbar',
              h('button.btn.primary', { onclick: () => renderEditor() }, icon('plus'), 'スライドショーを作る'),
              h('button.btn', { onclick: quickPlay }, icon('play'), 'すべての写真で再生'),
            ),
          ),
        ));
        return;
      }

      const cards = shows.map((show) => {
        const s = { ...DEFAULTS, ...show.settings };
        const items = (show.mediaIds || []).map((id) => map.get(id)).filter(Boolean);
        const missing = (show.mediaIds || []).length - items.length;
        const thumbs = items.slice(0, 4);
        return h('article.ss-card',
          h('div.ss-card-cover.n' + Math.max(1, thumbs.length), { onclick: () => play(show) },
            thumbs.length ? thumbs.map((m) => h('div', { style: { backgroundImage: `url("${mediaURL(m, 'thumb')}")` } })) : h('div.ss-card-blank'),
            h('span.ss-card-play', icon('play', 26)),
            h('span.ss-card-len', fmtDuration(estimate(items, s))),
          ),
          h('div.ss-card-body',
            h('h3', show.title || '無題のスライドショー'),
            h('p.muted.ss-card-meta', `${items.length}件 · ${fmtDate(show.createdAt)} 作成`),
            h('div.ss-card-chips',
              h('span.chip', TRANS_LABEL[s.transition] || 'フェード'),
              h('span.chip', `${s.duration}秒/枚`),
              s.bgmBlob ? h('span.chip.accent', icon('music', 12), 'BGM') : null,
              s.loop ? h('span.chip', 'ループ') : null,
              s.shuffle ? h('span.chip', 'シャッフル') : null,
              missing > 0 ? h('span.chip', `${missing}件は削除済み`) : null,
            ),
            h('div.ss-card-actions',
              h('button.btn.primary.small', { onclick: () => play(show), disabled: !items.length }, icon('play', 14), '再生'),
              h('button.btn.small', { onclick: () => renderEditor(show) }, icon('edit', 14), '編集'),
              h('button.icon-btn.ss-del', {
                'aria-label': '削除', title: '削除',
                onclick: async () => {
                  if (!(await confirmDialog(`「${show.title || '無題'}」を削除しますか？（写真は削除されません）`))) return;
                  await db.delete('shows', show.id);
                  toast('削除しました');
                  await load(); if (!disposed && mode === 'list') renderList();
                },
              }, icon('trash', 16)),
            ),
          ),
        );
      });
      root.replaceChildren(head, h('div.ss-grid', cards));
    }

    // ================= 作成 / 編集 =================
    function renderEditor(show) {
      mode = 'edit';
      editorCleanup?.(); editorCleanup = null;
      const map = mediaMap();
      const state = {
        id: show?.id,
        title: show?.title || `スライドショー ${shows.length + 1}`,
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
            h('div.ss-day-head', h('span', dayLabel(d)), h('small.muted', `${list.length}件`), btn),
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
          orderList.replaceChildren(h('li.ss-order-empty', '左の写真をタップして追加してください。'));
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
          h('span.ss-grip', { 'aria-hidden': 'true' }, '⋮⋮'),
          h('span.ss-idx', String(i + 1)),
          h('img', { src: mediaURL(m, 'thumb'), alt: '', draggable: false }),
          h('div.ss-row-text',
            h('span', m.caption || m.name || (m.type === 'video' ? '動画' : '写真')),
            h('small.muted', [jpDate(takenKey(m)), m.type === 'video' ? `動画 ${fmtDuration(slideSec(m, S))}` : ''].filter(Boolean).join(' · ')),
          ),
          h('div.ss-row-btns',
            h('button.icon-btn.ss-up', { 'aria-label': '上へ', disabled: i === 0, onclick: () => move(i, i - 1) }, icon('up', 16)),
            h('button.icon-btn.ss-down', { 'aria-label': '下へ', disabled: i === list.length - 1, onclick: () => move(i, i + 1) }, icon('down', 16)),
            h('button.icon-btn', { 'aria-label': '外す', onclick: () => toggle(m.id) }, icon('close', 16)),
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
          b.textContent = all ? 'この日を外す' : 'この日を選択';
        });
        buildOrder();
        const list = selected();
        orderCount.textContent = `${list.length}件`;
        totalLen.textContent = list.length ? `約 ${fmtDuration(estimate(list, S))}` : '';
        saveCount.textContent = list.length ? `${list.length}件 · 約 ${fmtDuration(estimate(list, S))}` : '写真を選んでください';
        favBtn.disabled = !pool().some((m) => m.favorite);
      }

      // ---- クイック選択 ----
      const favBtn = h('button.btn.small', { onclick: () => setSelection(pool().filter((m) => m.favorite).map((m) => m.id)) }, icon('heart', 14), 'お気に入りのみ');
      const daySel = h('select.ss-daysel', {
        onchange: () => {
          const d = daySel.value; daySel.value = '';
          if (!d) return;
          const ids = pool().filter((m) => ymd(takenKey(m)) === d).map((m) => m.id);
          setSelection(ids);
          toast(`${dayLabel(d)} の ${ids.length}件を選択しました`);
        },
      });
      const fillDaySel = () => {
        const ds = [...new Set(pool().map((m) => ymd(takenKey(m))))];
        daySel.replaceChildren(h('option', { value: '' }, '日ごと…'), ...ds.map((d) => h('option', { value: d }, dayLabel(d))));
      };
      fillDaySel();

      const quick = h('div.ss-quick',
        h('button.btn.small', { onclick: () => setSelection(pool().map((m) => m.id)) }, icon('check', 14), '全て'),
        favBtn,
        daySel,
        h('button.btn.small', { onclick: () => setSelection([]) }, '選択解除'),
      );

      // ---- 設定 ----
      const durOut = h('output.ss-dur-out', `${S.duration}秒`);
      const durRange = h('input', {
        type: 'range', min: 2, max: 10, step: 1, value: S.duration,
        oninput: () => { S.duration = Number(durRange.value); durOut.textContent = `${S.duration}秒`; refresh(); },
      });
      const seg = h('div.ss-seg', { role: 'radiogroup', 'aria-label': 'トランジション' }, TRANSITIONS.map(([v, label]) =>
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
            h('button.btn', { onclick: chooseBgm }, icon('music', 16), 'BGM を選ぶ'),
            h('small.hint', '端末内の音声ファイル（mp3 / m4a など）。フェードイン・アウトします。'),
          );
          return;
        }
        const pv = h('button.icon-btn', {
          'aria-label': '試聴', title: '試聴',
          onclick: () => {
            if (previewAudio) { stopPreview(); pv.replaceChildren(icon('play', 16)); return; }
            previewURL = URL.createObjectURL(S.bgmBlob);
            previewAudio = new Audio(previewURL);
            previewAudio.volume = BGM_VOL;
            previewAudio.onended = () => { stopPreview(); pv.replaceChildren(icon('play', 16)); };
            previewAudio.play().catch(() => toast('この音声は再生できません'));
            pv.replaceChildren(icon('pause', 16));
          },
        }, icon('play', 16));
        bgmBox.replaceChildren(h('div.ss-bgm-file',
          h('span.ss-bgm-icon', icon('music', 16)),
          h('span.ss-bgm-name', S.bgmName || 'BGM'),
          pv,
          h('button.icon-btn', { 'aria-label': 'BGM を変更', title: '変更', onclick: chooseBgm }, icon('edit', 16)),
          h('button.icon-btn', { 'aria-label': 'BGM を外す', title: '外す', onclick: () => { S.bgmBlob = null; S.bgmName = ''; renderBgm(); } }, icon('trash', 16)),
        ));
      }
      async function chooseBgm() {
        const [f] = await pickFiles({ accept: 'audio/*', multiple: false });
        if (!f) return;
        if (f.type && !f.type.startsWith('audio')) { toast('音声ファイルを選んでください'); return; }
        S.bgmBlob = f; S.bgmName = f.name.replace(/\.[^.]+$/, '');
        renderBgm();
      }
      renderBgm();

      const titleInput = h('input', { value: state.title, maxLength: 60, placeholder: '例: 京都 紅葉の3日間', oninput: () => { state.title = titleInput.value; } });

      // ---- 保存・戻る ----
      const back = async () => {
        if (isDirty() && !(await confirmDialog('変更を保存せずに一覧へ戻りますか？', { okLabel: '破棄して戻る' }))) return;
        renderList();
      };
      const preview = () => {
        if (!state.mediaIds.length) { toast('写真を選んでください'); return; }
        stopPreview(); renderBgm();
        play({ title: state.title, mediaIds: state.mediaIds, settings: S });
      };
      const save = async () => {
        if (!state.mediaIds.length) { toast('写真を1枚以上選んでください'); return; }
        const obj = {
          id: state.id, tripId, title: state.title.trim() || '無題のスライドショー',
          mediaIds: [...state.mediaIds], settings: { ...S },
          createdAt: state.createdAt || new Date().toISOString(),
        };
        try {
          await db.put('shows', obj);
        } catch (e) {
          console.error(e); toast('保存に失敗しました'); return;
        }
        toast('保存しました');
        await load();
        if (!disposed) renderList();
      };

      buildPicker();
      root.replaceChildren(
        h('div.section-head.ss-edit-head',
          h('button.btn.small', { onclick: back }, icon('back', 14), '一覧'),
          h('h2', show ? 'スライドショーを編集' : '新しいスライドショー'),
          h('div.toolbar',
            h('button.btn', { onclick: preview }, icon('play', 16), 'プレビュー'),
            h('button.btn.primary', { onclick: save }, icon('check', 16), '保存'),
          ),
        ),
        h('div.ss-editor',
          h('section.card.ss-pick-pane',
            h('div.ss-pane-head', h('h3', '写真を選ぶ'),
              h('label.ss-inline-check', h('input', {
                type: 'checkbox', checked: S.includeVideo,
                onchange: (e) => {
                  S.includeVideo = e.target.checked;
                  if (!S.includeVideo) state.mediaIds = state.mediaIds.filter((id) => map.get(id)?.type === 'image');
                  buildPicker(); fillDaySel(); refresh();
                },
              }), '動画も含める')),
            quick,
            pickerGrid,
          ),
          h('div.ss-side',
            h('section.card',
              field('タイトル', titleInput),
            ),
            h('section.card',
              h('div.ss-pane-head', h('h3', '再生順'), orderCount, totalLen,
                h('button.btn.small.ss-sort', {
                  onclick: () => setSelection([...selected()].sort(byTaken).map((m) => m.id)),
                  title: '撮影日時の順に並べ替え',
                }, '撮影順に並べる')),
              h('p.hint.ss-order-hint', 'ドラッグ、または ↑↓ ボタンで並べ替えできます。'),
              orderList,
            ),
            h('section.card.ss-settings',
              h('h3', '設定'),
              h('div.field', h('span.field-label', '1枚の表示秒数'), h('div.ss-range', durRange, durOut)),
              h('div.field', h('span.field-label', 'トランジション'), seg),
              h('div.ss-switches',
                sw('caption', 'キャプション表示', 'アルバムで付けた説明文'),
                sw('date', '日付表示', '撮影日と DAY 番号'),
                sw('titleCard', 'タイトルカード', '最初に旅のタイトルと日程'),
                sw('loop', 'ループ再生'),
                sw('shuffle', 'シャッフル', '再生のたびに順番をランダムに'),
              ),
              h('div.field', h('span.field-label', 'BGM'), bgmBox),
            ),
          ),
        ),
        h('div.ss-savebar',
          saveCount,
          h('button.btn', { onclick: preview }, icon('play', 16), 'プレビュー'),
          h('button.btn.primary', { onclick: save }, '保存'),
        ),
      );
      refresh();
    }

    await load();
    if (ctx.sub === 'new' && media.length) renderEditor(); else renderList();

    const off = onChange(async (store) => {
      if (disposed || mode !== 'list' || (store !== 'media' && store !== 'shows')) return;
      await load();
      if (!disposed && mode === 'list') renderList();
    });

    return () => {
      disposed = true;
      off();
      editorCleanup?.();
      player?.destroy();
      player = null;
    };
  },
};

// =====================================================================
// プレイヤー
// =====================================================================
function createPlayer({ trip, show, map, onClose }) {
  const s = { ...DEFAULTS, ...(show.settings || {}) };
  let list = (show.mediaIds || []).map((id) => map.get(id))
    .filter((m) => m && (m.type === 'image' || (m.type === 'video' && s.includeVideo !== false)));
  if (!list.length) { toast('再生できる写真がありません'); return null; }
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
  const playBtn = btn('pause', '一時停止 (Space)', () => togglePlay(), '.ss-btn-main');
  const fsBtn = btn('expand', '全画面', () => toggleFs());
  const bar = h('div.ss-progress-bar');
  const flash = h('div.ss-flash');
  const endcard = h('div.ss-endcard',
    h('div.ss-end-inner',
      h('p.ss-end-kicker', trip.title),
      h('h2.ss-end-title', 'おわり'),
      h('div.ss-end-actions',
        h('button.ss-pill', { onclick: () => restart() }, icon('play', 16), 'もう一度'),
        h('button.ss-pill.ghost', { onclick: () => close() }, icon('close', 16), '閉じる'),
      ),
    ),
  );
  const overlay = h('div.ss-player', { role: 'dialog', 'aria-label': `スライドショー: ${show.title || trip.title}`, tabindex: -1 },
    stage, hit,
    h('div.ss-top',
      h('div.ss-top-title', h('strong', show.title || trip.title), counter),
      fsBtn,
      btn('close', '閉じる (Esc)', () => close()),
    ),
    h('div.ss-bottom',
      h('div.ss-ctrls',
        btn('back', '前へ (←)', () => prev()),
        playBtn,
        h('button.ss-btn', { type: 'button', 'aria-label': '次へ (→)', title: '次へ (→)', onclick: () => next(), onmousedown: (e) => e.preventDefault() },
          h('span.ss-flip', icon('back', 20))),
      ),
    ),
    h('div.ss-progress', bar),
    flash, endcard,
  );
  if (!(document.fullscreenEnabled || document.webkitFullscreenEnabled)) fsBtn.hidden = true;

  const prevOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  document.body.append(overlay);
  overlay.focus({ preventScroll: true });

  // ---- 全画面 ----
  function enterFs() {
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
      const layer = h('div.ss-layer.ss-titlecard',
        cover ? h('div.ss-frame', h('div.ss-title-bg', { style: { backgroundImage: `url("${mediaURL(cover, 'full')}")` } })) : null,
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
    if (m.type === 'image') {
      if (preloaded?.src === mediaURL(m, 'full')) preloaded = null;
      el = h('img.ss-media', { src: mediaURL(m, 'full'), alt: m.caption || '', draggable: false });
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
      cover ? null : h('div.ss-backdrop', { style: { backgroundImage: `url("${mediaURL(m, 'thumb')}")` } }),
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
    const im = new Image();
    im.decoding = 'async';
    im.src = mediaURL(sl.m, 'full');
    im.decode?.().catch(() => {});
    preloaded = im;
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
    playBtn.setAttribute('aria-label', on ? '一時停止 (Space)' : '再生 (Space)');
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
