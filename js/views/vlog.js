// Vlog: 写真・動画をつないで動画を作る簡易エディタ（一覧 / 編集 / 書き出し）
//
// vlogs ストアの形:
//   {id, tripId, title, clips:[Clip], bgm: Blob|null, bgmName, settings:{...DEFAULT_SETTINGS}, createdAt, updatedAt}
// Clip:
//   {id, mediaId, kind:'image'|'video', start, end (動画トリム秒), duration (写真の表示秒),
//    caption, captionPos:'top'|'middle'|'bottom', transition:'cut'|'fade', motion:'none'|'in'|'out'}
//   テキストクリップ（日付カードなど）: {id, kind:'text', mediaId:null, text, duration, transition, ...}
// 思い出ムービー（おまかせ）で作ったものは auto:true。内蔵 BGM のときは bgmBuiltin:'pop'|'calm'|'genki', bgmSeconds
import { db, uid, mediaURL, onChange } from '../db.js';
import { h, icon, modal, toast, confirmDialog, field, empty, fmtDuration, pickFiles, tripDays } from '../ui.js';
import { Player, DEFAULT_SETTINGS, ASPECTS, clipLength, knownDuration, buildTimeline, isTextClip } from './vlog/engine.js';
import { runExport, canExport, pickMime } from './vlog/export.js';
import { planMovie, MOODS, LENGTHS } from './vlog/auto.js';
import { renderBgm, BGM_TRACKS, bgmLabel } from './vlog/bgm.js';

export default {
  id: 'vlog',
  title: 'Vlog',
  icon: 'vlog',
  async render(root, ctx) {
    if (ctx.sub === 'auto') return renderAuto(root, ctx);
    return ctx.sub ? renderEditor(root, ctx, ctx.sub) : renderList(root, ctx);
  },
};

// ---------------- モデル ----------------
const ASPECT_LABEL = { '16:9': '横長 16:9', '9:16': '縦長 9:16', '1:1': '正方形 1:1' };
const MAX_AUTO = 30;

function dotDate(d) {
  if (!d) return '';
  const [y, m, dd] = d.split('-');
  return `${y}.${Number(m)}.${Number(dd)}`;
}
function defaultTitleText(trip) {
  const s = trip.startDate, e = trip.endDate;
  let dates = '';
  if (s) dates = e && e !== s ? `${dotDate(s)} – ${e.slice(0, 4) === s.slice(0, 4) ? dotDate(e).slice(5) : dotDate(e)}` : dotDate(s);
  const sub = [trip.destination, dates].filter(Boolean).join('  ·  ');
  return sub ? `${trip.title}\n${sub}` : trip.title;
}

const byTaken = (a, b) => (a.takenAt || a.createdAt || '').localeCompare(b.takenAt || b.createdAt || '');

function newClip(m, motionIndex = 0) {
  const dur = knownDuration(m);
  return {
    id: uid(), mediaId: m.id, kind: m.type,
    start: 0, end: m.type === 'video' ? Math.round(Math.min(dur || 10, 10) * 10) / 10 : 0,
    duration: 3,
    caption: '', captionPos: 'bottom',
    transition: 'fade',
    motion: m.type === 'image' ? (motionIndex % 2 ? 'out' : 'in') : 'none',
  };
}

function normalize(v, trip) {
  v.settings = { ...DEFAULT_SETTINGS, titleText: defaultTitleText(trip), ...(v.settings || {}) };
  if (!ASPECTS[v.settings.aspect]) v.settings.aspect = '16:9';
  v.clips = (v.clips || []).map((c) => ({
    caption: '', captionPos: 'bottom', transition: 'fade', motion: 'none', start: 0, end: 0, duration: 3, ...c,
  }));
  v.bgm = v.bgm || null;
  v.bgmName = v.bgmName || '';
  return v;
}

function autoClips(media) {
  let n = 0;
  return media.slice().sort(byTaken).slice(0, MAX_AUTO).map((m) => newClip(m, m.type === 'image' ? n++ : 0));
}

function fmtSec(s) {
  return s < 60 ? `${(Math.round(s * 10) / 10).toFixed(1)}秒` : fmtDuration(s);
}

// ---------------- 一覧 ----------------
async function renderList(root, ctx) {
  const { trip, tripId } = ctx;
  const [vlogs, media] = await Promise.all([db.byTrip('vlogs', tripId), db.byTrip('media', tripId)]);
  const mediaMap = new Map(media.map((m) => [m.id, m]));
  vlogs.forEach((v) => normalize(v, trip));
  vlogs.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));

  const rerender = () => { root.replaceChildren(); renderList(root, ctx); };
  const open = (v) => ctx.navigate(`#/trip/${tripId}/vlog/${v.id}`);

  const create = () => {
    const titleIn = h('input', { name: 'title', value: `${trip.title} Vlog`, maxLength: 80 });
    const aspectSel = h('select', { name: 'aspect' }, Object.entries(ASPECT_LABEL).map(([k, l]) => h('option', { value: k }, l)));
    const auto = h('input', { type: 'checkbox', checked: true });
    const form = h('div.form',
      field('タイトル', titleIn),
      field('縦横比', aspectSel, '縦長は SNS のショート動画向けです'),
      h('label.vl-check', auto, h('span', `アルバムの素材を撮影順に並べて始める（最大${MAX_AUTO}件）`)),
    );
    modal({
      title: '新しい Vlog', content: form,
      actions: [
        { label: 'キャンセル' },
        {
          label: '作成して編集', primary: true, onClick: async () => {
            const title = titleIn.value.trim();
            if (!title) { toast('タイトルを入力してください'); return false; }
            const now = new Date().toISOString();
            const v = normalize({
              id: uid(), tripId, title, clips: auto.checked ? autoClips(media) : [], bgm: null, bgmName: '',
              settings: { aspect: aspectSel.value }, createdAt: now, updatedAt: now,
            }, trip);
            await db.put('vlogs', v);
            open(v);
          },
        },
      ],
    });
  };

  const rename = (v) => {
    const inp = h('input', { value: v.title, maxLength: 80 });
    modal({
      title: '名前を変更', content: h('div.form', field('タイトル', inp)),
      actions: [
        { label: 'キャンセル' },
        {
          label: '保存', primary: true, onClick: async () => {
            const t = inp.value.trim();
            if (!t) { toast('タイトルを入力してください'); return false; }
            await db.put('vlogs', { ...v, title: t, updatedAt: new Date().toISOString() });
            rerender();
          },
        },
      ],
    });
  };

  const remove = async (v) => {
    if (!(await confirmDialog(`Vlog「${v.title}」を削除します。素材の写真・動画は残ります。`))) return;
    await db.delete('vlogs', v.id);
    toast('削除しました');
    rerender();
  };

  const head = h('div.section-head',
    h('div', h('h2', 'Vlog'), h('p.muted.vl-lead', '写真と動画をつないで、旅の動画を作りましょう。')),
    media.length ? h('button.btn' + (vlogs.length ? '.primary' : ''), { onclick: create }, icon('plus'), '新しい Vlog') : null,
  );
  const cta = h('a.mv-cta', { href: `#/trip/${tripId}/vlog/auto` },
    h('span.mv-cta-icon', icon('sparkle', 24)),
    h('span.mv-cta-text', h('strong', '思い出ムービーをつくる（おまかせ）'), h('span', '写真を選んで BGM つきのムービーに。あとから編集もできます')),
    h('span.mv-cta-go', icon('forward', 20)),
  );

  if (!media.length) {
    root.append(head, empty('vlog', '素材がありません', 'アルバムに写真や動画を追加すると、Vlog を作れます。',
      h('button.btn.primary', { onclick: () => ctx.navigate(`#/trip/${tripId}/album`) }, icon('album'), 'アルバムへ')));
    return;
  }
  if (!vlogs.length) {
    const nImg = media.filter((m) => m.type === 'image').length;
    root.append(head, cta, empty('vlog', 'まだ Vlog がありません', `写真 ${nImg} 枚・動画 ${media.length - nImg} 本から動画を作れます。`,
      h('button.btn', { onclick: create }, icon('plus'), '自分で編集してつくる')));
    return;
  }

  const grid = h('div.vl-grid', vlogs.map((v) => {
    const first = v.clips.map((c) => mediaMap.get(c.mediaId)).find(Boolean);
    const { total } = buildTimeline(v, mediaMap);
    const upd = v.updatedAt ? new Date(v.updatedAt) : null;
    return h('article.vl-card',
      h('button.vl-card-cover', { onclick: () => open(v), 'aria-label': `${v.title} を開く` },
        first ? h('img', { src: mediaURL(first, 'thumb'), alt: '', loading: 'lazy' }) : h('span.vl-card-ph', icon('vlog', 32)),
        h('span.vl-card-aspect', v.settings.aspect),
        total ? h('span.vl-card-dur', fmtDuration(total)) : null,
        h('span.vl-card-play', icon('play', 22)),
      ),
      h('div.vl-card-body',
        h('div.vl-card-text',
          h('h3', v.title),
          h('p.muted', v.auto ? h('span.chip.sun.mv-auto-chip', 'おまかせ') : null, [`${v.clips.length}クリップ`, v.bgm ? 'BGMあり' : null, upd ? `${upd.getMonth() + 1}/${upd.getDate()} 更新` : null].filter(Boolean).join(' · ')),
        ),
        h('div.vl-card-actions',
          h('button.icon-btn', { onclick: () => rename(v), 'aria-label': '名前を変更', title: '名前を変更' }, icon('edit')),
          h('button.icon-btn.vl-danger', { onclick: () => remove(v), 'aria-label': '削除', title: '削除' }, icon('trash')),
        ),
      ),
    );
  }));
  root.append(head, cta, grid);
}

// ---------------- 思い出ムービー（おまかせ） ----------------
let justCreated = null; // 作成直後のエディタで一言出すため

async function renderAuto(root, ctx) {
  const { trip, tripId } = ctx;
  const listHash = `#/trip/${tripId}/vlog`;
  const media = await db.byTrip('media', tripId);
  root.classList.add('mv-page');
  let disposed = false;
  let preview = null; // {audio, url}
  const stopPreview = () => {
    if (!preview) return;
    preview.audio.pause();
    URL.revokeObjectURL(preview.url);
    preview = null;
    listenBtn?.classList.remove('playing');
  };

  const back = h('a.btn.small', { href: listHash }, icon('back', 16), 'Vlog 一覧');
  if (!media.length) {
    root.append(h('div.mv-top', back), empty('movie', '写真や動画がまだありません', 'アルバムに旅の写真・動画を追加すると、おまかせで思い出ムービーを作れます。',
      h('button.btn.primary', { onclick: () => ctx.navigate(`#/trip/${tripId}/album`) }, icon('album'), 'アルバムへ')));
    return;
  }

  const nImg = media.filter((m) => m.type === 'image').length;
  const nVid = media.length - nImg;
  const days = tripDays(trip);
  const st = { length: 60, aspect: '9:16', mood: 'pop', bgm: 'auto', own: null };

  // 表紙: お気に入り優先で最大4枚
  const covers = media.slice().sort((a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) || byTaken(a, b)).slice(0, 4);

  /** チップ型の単一選択 */
  const chips = (options, get, set, cls = '') => {
    const wrap = h('div.mv-chips' + cls, { role: 'radiogroup' });
    const paint = () => wrap.querySelectorAll('button').forEach((b) => {
      const on = b.dataset.v === String(get());
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
    for (const o of options) {
      wrap.append(h('button.mv-chip', { type: 'button', role: 'radio', dataset: { v: String(o.v) }, onclick: () => { set(o.v); paint(); } },
        o.dot ? h('span.mv-dot', { class: 'mv-dot-' + o.dot }) : null, o.label, o.sub ? h('small', o.sub) : null));
    }
    paint();
    return { el: wrap, paint };
  };

  const lengthSel = chips(LENGTHS.map((v) => ({ v, label: `${v}秒` })), () => st.length, (v) => { st.length = v; });
  const aspectSel = chips([
    { v: '9:16', label: '縦 9:16', sub: 'スマホ・SNS' }, { v: '16:9', label: '横 16:9', sub: 'テレビ・PC' }, { v: '1:1', label: '正方形' },
  ], () => st.aspect, (v) => { st.aspect = v; });
  const moodSel = chips(Object.entries(MOODS).map(([v, m]) => ({ v, label: m.label, dot: v })), () => st.mood, (v) => { st.mood = v; if (st.bgm === 'auto') stopPreview(); });

  const ownName = h('span.mv-own-name');
  const bgmSel = chips([
    { v: 'auto', label: '雰囲気に合わせる' },
    ...Object.entries(BGM_TRACKS).map(([v, t]) => ({ v, label: t.label })),
    { v: 'own', label: '自分の曲…' },
    { v: 'none', label: 'なし' },
  ], () => st.bgm, async (v) => {
    stopPreview();
    if (v === 'own') {
      const [f] = await pickFiles({ accept: 'audio/*', multiple: false });
      if (f && (f.type.startsWith('audio') || /\.(mp3|m4a|aac|wav|ogg|oga|flac|opus)$/i.test(f.name)) && f.size <= 60e6) {
        st.own = f; st.bgm = 'own'; ownName.textContent = `♪ ${f.name}`;
      } else if (f) toast('60MB 以下の音声ファイルを選んでください');
      bgmSel.paint();
      listenBtn.hidden = st.bgm === 'own' || st.bgm === 'none';
      return;
    }
    st.bgm = v;
    listenBtn.hidden = v === 'none';
  });

  const builtinKey = () => (st.bgm === 'auto' ? st.mood : BGM_TRACKS[st.bgm] ? st.bgm : null);
  const listenBtn = h('button.btn.small.mv-listen', {
    type: 'button',
    onclick: async () => {
      if (preview) { stopPreview(); return; }
      const key = builtinKey();
      if (!key) return;
      listenBtn.disabled = true;
      try {
        const blob = await renderBgm(key, 12, { fadeOut: 1.5 });
        if (disposed) return;
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        preview = { audio, url };
        audio.onended = stopPreview;
        await audio.play();
        listenBtn.classList.add('playing');
      } catch (e) { console.warn(e); stopPreview(); toast('試聴できませんでした'); }
      finally { listenBtn.disabled = false; }
    },
  }, icon('play', 14), h('span.mv-listen-on', '試聴'), h('span.mv-listen-off', '停止'));

  const goBtn = h('button.btn.primary.mv-go', { onclick: generate }, icon('sparkle', 20), h('span', 'ムービーをつくる'));
  const status = h('p.mv-status.muted', { 'aria-live': 'polite' });

  const summary = [`写真${nImg}枚`, nVid ? `動画${nVid}本` : null, days.length ? `${days.length}日間` : null].filter(Boolean).join('・');
  const sheet = h('section.mv-sheet',
    h('div.mv-hero',
      h('div.mv-covers', covers.map((m, i) => h('img', { src: mediaURL(m, 'thumb'), alt: '', style: { '--i': i } }))),
      h('div.mv-hero-text',
        h('span.chip.sun', icon('sparkle', 12), 'おまかせ'),
        h('h2', '思い出ムービーをつくる'),
        h('p.muted', `${trip.title}（${summary}）から、いい写真を選んで BGM つきのムービーにします。`),
      ),
    ),
    h('div.mv-opts',
      h('div.mv-opt', h('span.mv-opt-label', '長さ'), lengthSel.el),
      h('div.mv-opt', h('span.mv-opt-label', '縦横'), aspectSel.el),
      h('div.mv-opt', h('span.mv-opt-label', '雰囲気'), moodSel.el),
      h('div.mv-opt', h('span.mv-opt-label', 'BGM', listenBtn), bgmSel.el, ownName),
    ),
    goBtn,
    status,
    h('p.hint.mv-note', 'お気に入り（♥）の写真を優先して、日ごとにバランスよく選びます。できたムービーはあとから自由に編集・書き出しできます。'),
  );
  root.append(h('div.mv-top', back), sheet);

  async function generate() {
    if (goBtn.disabled) return;
    stopPreview();
    goBtn.disabled = true;
    goBtn.classList.add('mv-busy');
    goBtn.querySelector('span').textContent = 'つくっています…';
    try {
      status.textContent = '写真を選んでいます…';
      const [allMedia, plans, entries] = await Promise.all([db.byTrip('media', tripId), db.byTrip('plans', tripId), db.byTrip('entries', tripId)]);
      const res = planMovie({
        trip, tripDays: days, media: allMedia, plans, entries,
        length: st.length, mood: st.mood, aspect: st.aspect, titleText: defaultTitleText(trip), uid,
      });
      let bgm = null, bgmName = '', bgmBuiltin = null, bgmSeconds = null;
      const key = builtinKey();
      if (key) {
        status.textContent = 'BGM をつくっています…';
        await new Promise((r) => setTimeout(r, 30)); // 文言を描画させる
        bgmSeconds = Math.max(10, Math.ceil(res.total) + 1);
        try { bgm = await renderBgm(key, bgmSeconds); bgmName = bgmLabel(key); bgmBuiltin = key; }
        catch (e) { console.warn(e); bgmSeconds = null; toast('BGM を作れなかったため、BGM なしで作ります'); }
      } else if (st.bgm === 'own' && st.own) { bgm = st.own; bgmName = st.own.name; }
      status.textContent = '仕上げています…';
      const now = new Date().toISOString();
      const v = normalize({
        id: uid(), tripId, auto: true, title: `${trip.title} 思い出ムービー`,
        clips: res.clips, bgm, bgmName, bgmBuiltin, bgmSeconds,
        settings: res.settings, createdAt: now, updatedAt: now,
      }, trip);
      await db.put('vlogs', v);
      if (disposed) return;
      justCreated = v.id;
      location.replace(`#/trip/${tripId}/vlog/${v.id}`); // 戻るでこの画面に戻らないように
    } catch (e) {
      console.error(e);
      if (disposed) return;
      toast('ムービーを作れませんでした: ' + (e.message || e), 4000);
      status.textContent = '';
      goBtn.disabled = false;
      goBtn.classList.remove('mv-busy');
      goBtn.querySelector('span').textContent = 'ムービーをつくる';
    }
  }

  return () => { disposed = true; stopPreview(); };
}

// ---------------- エディタ ----------------
async function renderEditor(root, ctx, vlogId) {
  const { trip, tripId } = ctx;
  const listHash = `#/trip/${tripId}/vlog`;
  const stored = await db.get('vlogs', vlogId);
  if (!stored || stored.tripId !== tripId) {
    toast('Vlog が見つかりません');
    ctx.navigate(listHash);
    return;
  }
  const vlog = normalize(stored, trip);
  let media = (await db.byTrip('media', tripId)).sort(byTaken);
  let mediaMap = new Map(media.map((m) => [m.id, m]));

  let disposed = false;
  let bgmBusy = false;
  let selectedId = null;
  let panel = 'settings';
  let exportHandle = null;
  const exportTrack = { recorder: null };

  // ---- 保存（デバウンス） ----
  let saveTimer = null, dirty = false;
  const saveState = h('span.vl-save', '保存済み');
  function scheduleSave() {
    dirty = true;
    saveState.textContent = '編集中…';
    saveState.classList.remove('ok');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 700);
  }
  async function save() {
    clearTimeout(saveTimer);
    if (!dirty) return;
    dirty = false;
    vlog.updatedAt = new Date().toISOString();
    try {
      await db.put('vlogs', vlog);
      if (!disposed) { saveState.textContent = '保存済み'; saveState.classList.add('ok'); }
    } catch (e) {
      console.error(e);
      if (!disposed) saveState.textContent = '保存に失敗しました';
    }
  }

  // 削除済み素材のクリップを除外
  const alive = (c) => isTextClip(c) || mediaMap.has(c.mediaId);
  const missing = vlog.clips.filter((c) => !alive(c)).length;
  if (missing) {
    vlog.clips = vlog.clips.filter(alive);
    toast(`削除された素材のクリップ ${missing} 件を外しました`);
    scheduleSave();
  }

  // ---- プレビュー ----
  const canvas = h('canvas.vl-canvas', { width: 1280, height: 720 });
  const hidden = h('div.vl-hidden', { 'aria-hidden': 'true' });
  const player = new Player(canvas, hidden);

  const playBtn = h('button.vl-play', { onclick: () => player.toggle(), 'aria-label': '再生' }, icon('play', 20));
  const timeLabel = h('span.vl-time', '0:00 / 0:00');
  const scrub = h('input.vl-scrub', { type: 'range', min: 0, max: 1, step: 0.01, value: 0, 'aria-label': '再生位置' });
  let scrubbing = false, scrubResume = false;
  scrub.addEventListener('pointerdown', () => { scrubbing = true; });
  scrub.addEventListener('input', () => {
    if (player.playing) { scrubResume = true; player.pause(); }
    player.seek(Number(scrub.value));
  });
  scrub.addEventListener('change', () => {
    scrubbing = false;
    if (scrubResume) { scrubResume = false; player.play(); }
  });
  const stage = h('div.vl-stage', { onclick: (e) => { if (e.target === canvas) player.toggle(); } }, canvas);
  const preview = h('section.vl-preview.card',
    stage,
    h('div.vl-transport',
      playBtn,
      h('button.icon-btn', { onclick: () => player.seek(0), 'aria-label': '先頭へ', title: '先頭へ' }, icon('back')),
      scrub,
      timeLabel,
    ),
  );

  let lastActive = null;
  player.onTime = (t) => {
    if (!scrubbing) scrub.value = t;
    timeLabel.textContent = `${fmtDuration(t)} / ${fmtDuration(player.total)}`;
    const c = player.clipAt(t);
    const id = c?.id || null;
    if (id !== lastActive) {
      lastActive = id;
      track.querySelectorAll('.vl-tcard.playing').forEach((el) => el.classList.remove('playing'));
      if (id) track.querySelector(`.vl-tcard[data-id="${id}"]`)?.classList.add('playing');
    }
  };
  player.onState = (playing) => {
    playBtn.replaceChildren(icon(playing ? 'pause' : 'play', 20));
    playBtn.setAttribute('aria-label', playing ? '一時停止' : '再生');
    stage.classList.toggle('is-playing', playing);
  };
  player.onMeta = (mediaId, dur) => {
    // 実測した尺でトリム範囲を補正
    let touched = false;
    for (const c of vlog.clips) {
      if (c.mediaId !== mediaId || c.kind !== 'video') continue;
      if (c.end > dur + 0.01) { c.end = Math.round(dur * 10) / 10; touched = true; }
      if (c.start > c.end - 0.3) { c.start = Math.max(0, c.end - 0.3); touched = true; }
    }
    if (touched) { changed(); if (panel === 'clip') renderInspector(); }
  };

  // ---- 上部バー ----
  const titleInput = h('input.vl-title-input', {
    value: vlog.title, maxLength: 80, 'aria-label': 'Vlog のタイトル',
    oninput: () => { vlog.title = titleInput.value.trim() || '無題の Vlog'; scheduleSave(); },
  });
  const exportBtn = h('button.btn.primary', { onclick: doExport }, icon('download'), h('span', '書き出し'));
  const top = h('div.vl-top',
    h('button.btn.small', { onclick: () => ctx.navigate(listHash) }, icon('back', 16), h('span.vl-hide-sm', 'Vlog 一覧')),
    h('div.vl-top-title', titleInput, saveState),
    exportBtn,
  );

  // ---- タイムライン ----
  const track = h('div.vl-track');
  const tlInfo = h('span.muted.vl-tl-info');
  const timeline = h('section.vl-timeline.card',
    h('div.vl-sec-head',
      h('h3', 'タイムライン'),
      tlInfo,
      h('span.hint.vl-only-fine', 'ドラッグで並べ替え'),
      h('button.btn.small.mv-add-text', { onclick: () => addTextClip() }, icon('plus', 14), 'テキスト'),
    ),
    track,
  );

  // ---- インスペクタ ----
  const tabClip = h('button.vl-tab', { onclick: () => { if (selectedId) { panel = 'clip'; renderInspector(); } } }, 'クリップ');
  const tabSet = h('button.vl-tab', { onclick: () => { panel = 'settings'; renderInspector(); } }, '全体設定');
  const inspBody = h('div.vl-insp-body');
  const inspector = h('aside.vl-inspector.card', h('div.vl-insp-scroll', h('div.vl-tabs', tabClip, tabSet), inspBody));

  // ---- 素材 ----
  const binGrid = h('div.vl-bin');
  const binSec = h('section.vl-bin-sec.card',
    h('div.vl-sec-head',
      h('h3', '素材'),
      h('span.muted.vl-tl-info', 'タップで末尾に追加'),
      h('button.btn.small', { onclick: addUnused }, icon('plus', 14), '未使用をすべて追加'),
    ),
    binGrid,
  );

  root.classList.add('vl-editor-page');
  root.append(top, h('div.vl-editor', preview, inspector, timeline, binSec), hidden);

  // ---------------- 処理 ----------------
  function changed({ timeline: tl = true } = {}) {
    player.setData(vlog, mediaMap);
    scrub.max = Math.max(0.01, player.total);
    timeLabel.textContent = `${fmtDuration(player.t)} / ${fmtDuration(player.total)}`;
    tlInfo.textContent = `${vlog.clips.length}クリップ · ${fmtDuration(player.total)}`;
    exportBtn.disabled = !player.total;
    if (tl) renderTimeline();
    scheduleSave();
  }

  function selected() { return vlog.clips.find((c) => c.id === selectedId) || null; }

  function select(id, { seek = true } = {}) {
    selectedId = id;
    panel = id ? 'clip' : 'settings';
    track.querySelectorAll('.vl-tcard').forEach((el) => el.classList.toggle('selected', !!id && el.dataset.id === id));
    renderInspector();
    if (seek && id) {
      const s = player.segOf(id);
      if (s) player.seek(s.start + (s.fadeIn || 0) + 0.001);
    }
  }

  function moveClip(id, toIndex) {
    const from = vlog.clips.findIndex((c) => c.id === id);
    if (from < 0) return;
    toIndex = Math.max(0, Math.min(vlog.clips.length - 1, toIndex));
    if (from === toIndex) return;
    const [c] = vlog.clips.splice(from, 1);
    vlog.clips.splice(toIndex, 0, c);
    changed();
    if (selectedId === id) renderInspector();
    if (!player.playing) player.seek(player.t);
  }

  function removeClip(id) {
    vlog.clips = vlog.clips.filter((c) => c.id !== id);
    if (selectedId === id) { selectedId = null; panel = 'settings'; }
    changed();
    renderInspector();
    if (!player.playing) player.seek(player.t);
  }

  function addClip(m, { quiet = false } = {}) {
    const nImages = vlog.clips.filter((c) => c.kind === 'image').length;
    const c = newClip(m, nImages);
    if (player.durations.has(m.id)) c.end = Math.round(Math.min(player.durations.get(m.id), 10) * 10) / 10;
    vlog.clips.push(c);
    if (!quiet) {
      changed();
      renderBin();
      requestAnimationFrame(() => {
        track.scrollTo({ left: track.scrollWidth, behavior: 'smooth' });
        const el = track.querySelector(`.vl-tcard[data-id="${c.id}"]`);
        el?.classList.add('flash');
      });
      toast(`${m.type === 'video' ? '動画' : '写真'}を追加しました`, 1200);
    }
    return c;
  }

  /** テキストカード（日付・見出し）を選択中クリップの後ろ（なければ末尾）に追加 */
  function addTextClip() {
    const c = {
      id: uid(), kind: 'text', mediaId: null, text: 'テキスト', duration: 2.5,
      caption: '', captionPos: 'bottom', transition: 'fade', motion: 'none', start: 0, end: 0,
    };
    const at = vlog.clips.findIndex((x) => x.id === selectedId);
    vlog.clips.splice(at < 0 ? vlog.clips.length : at + 1, 0, c);
    changed();
    select(c.id);
  }

  function addUnused() {
    const used = new Set(vlog.clips.map((c) => c.mediaId));
    const list = media.filter((m) => !used.has(m.id));
    if (!list.length) { toast('未使用の素材はありません'); return; }
    list.forEach((m) => addClip(m, { quiet: true }));
    changed();
    renderBin();
    toast(`${list.length}件を追加しました`);
  }

  // ---- タイムライン描画 ----
  const fine = window.matchMedia('(pointer: fine)').matches;
  let dragId = null;

  function connector(c) {
    const fade = c.transition === 'fade';
    return h('button.vl-trans' + (fade ? '.fade' : ''), {
      title: fade ? 'フェード（クリックでカットに切替）' : 'カット（クリックでフェードに切替）',
      'aria-label': fade ? '切り替え: フェード' : '切り替え: カット',
      onclick: (e) => {
        e.stopPropagation();
        c.transition = fade ? 'cut' : 'fade';
        changed();
        if (selectedId === c.id) renderInspector();
        if (!player.playing) player.seek(player.t);
      },
    }, h('span'));
  }

  function specialCard(kind) {
    const isTitle = kind === 'title';
    return h('button.vl-tcard.special', {
      onclick: () => { select(null); if (isTitle) player.seek(0); else player.seek(Math.max(0, player.total - 2)); },
      title: isTitle ? 'タイトルカード（全体設定で編集）' : 'エンディング（全体設定で編集）',
    },
    h('span.vl-special-label', isTitle ? 'タイトル' : 'エンド'),
    h('span.vl-tdur', isTitle ? '3.0秒' : '3.5秒'));
  }

  function renderTimeline() {
    const S = vlog.settings;
    const items = [];
    const titleOn = S.titleOn && S.titleText.trim();
    const endOn = S.endOn && S.endText.trim();
    if (titleOn) items.push(specialCard('title'));
    vlog.clips.forEach((c, i) => {
      const m = mediaMap.get(c.mediaId);
      const isText = isTextClip(c);
      if (!m && !isText) return;
      if (i > 0 || titleOn) items.push(connector(c));
      const card = h('div.vl-tcard' + (isText ? '.mv-ttext' : '') + (c.id === selectedId ? '.selected' : '') + (c.id === lastActive ? '.playing' : ''), {
        dataset: { id: c.id },
        tabIndex: 0,
        role: 'button',
        'aria-label': `クリップ ${i + 1}`,
        draggable: fine,
        onclick: () => select(c.id),
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(c.id); } },
      },
      isText
        ? h('span.mv-ttext-label', (c.text || '').trim().split('\n')[0] || 'テキスト')
        : h('img', { src: mediaURL(m, 'thumb'), alt: '', loading: 'lazy', draggable: false }),
      h('span.vl-tidx', String(i + 1)),
      c.kind === 'video' ? h('span.vl-tkind', icon('vlog', 12)) : null,
      c.caption?.trim() ? h('span.vl-tcap', 'T') : null,
      h('span.vl-tdur', fmtSec(clipLength(c))),
      h('button.vl-tdel', {
        'aria-label': 'クリップを削除', title: '削除',
        onclick: (e) => { e.stopPropagation(); removeClip(c.id); },
      }, icon('close', 12)),
      );
      if (fine) {
        card.addEventListener('dragstart', (e) => {
          dragId = c.id;
          card.classList.add('dragging');
          e.dataTransfer.effectAllowed = 'move';
          try { e.dataTransfer.setData('text/plain', c.id); } catch {}
        });
        card.addEventListener('dragend', () => {
          dragId = null;
          track.querySelectorAll('.dragging,.drop-before,.drop-after').forEach((el) => el.classList.remove('dragging', 'drop-before', 'drop-after'));
        });
        card.addEventListener('dragover', (e) => {
          if (!dragId || dragId === c.id) return;
          e.preventDefault();
          const r = card.getBoundingClientRect();
          const after = e.clientX > r.left + r.width / 2;
          card.classList.toggle('drop-after', after);
          card.classList.toggle('drop-before', !after);
        });
        card.addEventListener('dragleave', () => card.classList.remove('drop-before', 'drop-after'));
        card.addEventListener('drop', (e) => {
          e.preventDefault();
          if (!dragId || dragId === c.id) return;
          const after = card.classList.contains('drop-after');
          const from = vlog.clips.findIndex((x) => x.id === dragId);
          let to = vlog.clips.findIndex((x) => x.id === c.id) + (after ? 1 : 0);
          if (from < to) to -= 1;
          moveClip(dragId, to);
        });
      }
      items.push(card);
    });
    if (!vlog.clips.length) items.push(h('div.vl-track-empty', icon('plus', 18), '下の「素材」をタップしてクリップを追加'));
    if (endOn) {
      if (vlog.clips.length) items.push(h('span.vl-trans.fade.static', h('span')));
      items.push(specialCard('end'));
    }
    track.replaceChildren(...items);
  }

  // ---- 素材ビン ----
  function renderBin() {
    const counts = new Map();
    for (const c of vlog.clips) counts.set(c.mediaId, (counts.get(c.mediaId) || 0) + 1);
    if (!media.length) {
      binGrid.replaceChildren(h('div.vl-bin-empty',
        h('p.muted', '素材がありません。'),
        h('button.btn.small', { onclick: () => ctx.navigate(`#/trip/${tripId}/album`) }, icon('album', 14), 'アルバムへ')));
      return;
    }
    binGrid.replaceChildren(...media.map((m) => {
      const n = counts.get(m.id) || 0;
      const dur = player.durations.get(m.id) || knownDuration(m);
      return h('button.vl-bin-item' + (n ? '.used' : ''), {
        onclick: () => addClip(m), title: m.name || '', 'aria-label': `${m.type === 'video' ? '動画' : '写真'}を追加`,
      },
      h('img', { src: mediaURL(m, 'thumb'), alt: '', loading: 'lazy' }),
      m.type === 'video' ? h('span.vl-bin-badge', icon('vlog', 11), dur ? fmtDuration(dur) : '') : null,
      n ? h('span.vl-bin-used', `×${n}`) : null,
      h('span.vl-bin-add', icon('plus', 18)),
      );
    }));
  }

  // ---- インスペクタ描画 ----
  function seg(options, value, onPick) {
    const wrap = h('div.vl-seg', { role: 'radiogroup' });
    for (const [v, label] of options) {
      wrap.append(h('button' + (v === value ? '.active' : ''), {
        type: 'button', role: 'radio', 'aria-checked': String(v === value),
        onclick: () => {
          wrap.querySelectorAll('button').forEach((b) => { b.classList.remove('active'); b.setAttribute('aria-checked', 'false'); });
          const b = wrap.children[options.findIndex((o) => o[0] === v)];
          b.classList.add('active'); b.setAttribute('aria-checked', 'true');
          onPick(v);
        },
      }, label));
    }
    return wrap;
  }

  /** range + number の連動入力。戻り値 {el, set(v)} */
  function slider({ label, value, min, max, step, unit = '秒', onInput }) {
    const range = h('input', { type: 'range', min, max, step, value, 'aria-label': label });
    const num = h('input.vl-num', { type: 'number', min, max, step, value: round(value), 'aria-label': label });
    const set = (v) => { range.value = v; num.value = round(v); };
    range.addEventListener('input', () => { const v = onInput(Number(range.value)); if (v != null) set(v); });
    num.addEventListener('change', () => {
      const raw = Number(num.value);
      if (!Number.isFinite(raw)) { set(Number(range.value)); return; }
      const v = onInput(raw); if (v != null) set(v);
    });
    const el = h('div.vl-slider', h('span.vl-slider-label', label), range, h('span.vl-num-wrap', num, h('small', unit)));
    return { el, set, range, num };
  }
  const round = (v) => Math.round(v * 10) / 10;

  function clipPanel(c) {
    const m = mediaMap.get(c.mediaId);
    const idx = vlog.clips.indexOf(c);
    const lenLabel = h('strong', fmtSec(clipLength(c)));
    const afterEdit = (seekTo) => {
      lenLabel.textContent = fmtSec(clipLength(c));
      changed();
      if (seekTo) { const s = player.segOf(c.id); if (s) player.seek(seekTo(s)); }
    };

    const isText = isTextClip(c);
    const head = h('div.vl-insp-head',
      isText ? h('span.mv-insp-ticon', 'T') : h('img', { src: mediaURL(m, 'thumb'), alt: '' }),
      h('div.vl-insp-name',
        h('strong', `クリップ ${idx + 1} / ${vlog.clips.length}`),
        h('small.muted', `${isText ? 'テキスト' : c.kind === 'video' ? '動画' : '写真'} · 長さ `, lenLabel),
      ),
      h('div.vl-insp-tools',
        h('button.icon-btn', { onclick: () => moveClip(c.id, idx - 1), disabled: idx === 0, 'aria-label': '前へ移動', title: '前へ' }, icon('back')),
        h('button.icon-btn', { onclick: () => moveClip(c.id, idx + 1), disabled: idx === vlog.clips.length - 1, 'aria-label': '後ろへ移動', title: '後ろへ' }, icon('forward')),
        h('button.icon-btn.vl-danger', { onclick: () => removeClip(c.id), 'aria-label': 'クリップを削除', title: '削除' }, icon('trash')),
      ),
    );

    const parts = [head];

    if (isText) {
      const ta = h('textarea', {
        rows: 3, value: c.text || '', maxLength: 120, placeholder: 'DAY 1\n清水寺 → 哲学の道',
        oninput: () => {
          c.text = ta.value;
          changed({ timeline: false });
          const lab = track.querySelector(`.vl-tcard[data-id="${c.id}"] .mv-ttext-label`);
          if (lab) lab.textContent = c.text.trim().split('\n')[0] || 'テキスト';
          const s = player.segOf(c.id); if (s && !player.playing) player.seek(s.start + s.dur * 0.6);
        },
      });
      const sDur = slider({
        label: '表示時間', value: c.duration, min: 1, max: 8, step: 0.5,
        onInput: (v) => { c.duration = Math.max(0.5, Math.min(30, round(v))); afterEdit(null); return c.duration; },
      });
      parts.push(h('div.vl-group',
        h('div.vl-group-title', 'テキストカード'),
        ta,
        h('small.hint', '1行目が大きな見出しになります'),
        sDur.el,
      ));
      parts.push(h('div.vl-group',
        h('div.vl-group-title', '切り替え', h('small.muted', '前のクリップから')),
        seg([['cut', 'カット'], ['fade', 'フェード']], c.transition || 'cut', (v) => { c.transition = v; changed(); }),
      ));
      return parts;
    }

    if (c.kind === 'video') {
      const dur = player.durations.get(m.id) || knownDuration(m) || Math.max(c.end, 10);
      let sStart, sEnd;
      sStart = slider({
        label: '開始', value: c.start, min: 0, max: round(dur), step: 0.1,
        onInput: (v) => {
          c.start = round(Math.max(0, Math.min(v, c.end - 0.3)));
          afterEdit((s) => s.start + s.fadeIn + 0.001);
          return c.start;
        },
      });
      sEnd = slider({
        label: '終了', value: c.end, min: 0, max: round(dur), step: 0.1,
        onInput: (v) => {
          c.end = round(Math.min(dur, Math.max(v, c.start + 0.3)));
          afterEdit((s) => s.end - 0.05);
          return c.end;
        },
      });
      parts.push(h('div.vl-group',
        h('div.vl-group-title', 'トリミング', h('small.muted', `元の長さ ${fmtSec(dur)}`)),
        sStart.el, sEnd.el,
        h('div.vl-row-btns',
          h('button.btn.small', {
            onclick: () => {
              const s = player.segOf(c.id);
              if (!s || player.t < s.start || player.t > s.end) { toast('プレビューをこのクリップの位置にしてください'); return; }
              const at = round(c.start + (player.t - s.start));
              if (at >= c.end - 0.3) { toast('終了より前の位置を選んでください'); return; }
              c.start = at; sStart.set(c.start); afterEdit((x) => x.start + x.fadeIn + 0.001);
            },
          }, '現在位置を開始に'),
          h('button.btn.small', {
            onclick: () => { c.start = 0; c.end = round(dur); sStart.set(0); sEnd.set(c.end); afterEdit(null); },
          }, '全体を使う'),
        ),
      ));
    } else {
      const sDur = slider({
        label: '表示時間', value: c.duration, min: 1, max: 10, step: 0.5,
        onInput: (v) => { c.duration = Math.max(0.5, Math.min(30, round(v))); afterEdit(null); return c.duration; },
      });
      parts.push(h('div.vl-group',
        h('div.vl-group-title', '写真'),
        sDur.el,
        h('div.vl-field', h('span.field-label', '動き（ケン・バーンズ）'),
          seg([['none', 'なし'], ['in', 'ズームイン'], ['out', 'ズームアウト']], c.motion || 'none', (v) => {
            c.motion = v; changed({ timeline: false }); const s = player.segOf(c.id); if (s && !player.playing) player.seek(s.start + s.dur * 0.7);
          })),
      ));
    }

    const cap = h('textarea', {
      rows: 2, value: c.caption || '', placeholder: '例: 朝の清水寺', maxLength: 120,
      oninput: () => { c.caption = cap.value; changed({ timeline: false }); const card = track.querySelector(`.vl-tcard[data-id="${c.id}"]`); if (card) { const has = !!c.caption.trim(); const mark = card.querySelector('.vl-tcap'); if (has && !mark) card.append(h('span.vl-tcap', 'T')); if (!has) mark?.remove(); } showCaption(); },
    });
    const showCaption = () => {
      const s = player.segOf(c.id);
      if (s && !player.playing && (player.t < s.start + s.fadeIn || player.t > s.end - 0.4)) player.seek(s.start + Math.min(s.dur * 0.5, s.fadeIn + 0.6));
    };
    parts.push(h('div.vl-group',
      h('div.vl-group-title', 'キャプション'),
      cap,
      h('div.vl-field', h('span.field-label', '位置'),
        seg([['top', '上'], ['middle', '中'], ['bottom', '下']], c.captionPos || 'bottom', (v) => { c.captionPos = v; changed({ timeline: false }); showCaption(); })),
    ));

    parts.push(h('div.vl-group',
      h('div.vl-group-title', '切り替え', h('small.muted', '前のクリップから')),
      seg([['cut', 'カット'], ['fade', 'フェード']], c.transition || 'cut', (v) => {
        c.transition = v; changed();
        const s = player.segOf(c.id); if (s && !player.playing) player.seek(Math.max(0, s.start - 0.4));
      }),
    ));
    return parts;
  }

  function settingsPanel() {
    const S = vlog.settings;
    const parts = [];

    parts.push(h('div.vl-group',
      h('div.vl-group-title', '縦横比'),
      seg(Object.entries(ASPECT_LABEL), S.aspect, (v) => { S.aspect = v; changed({ timeline: false }); player.seek(player.t); }),
    ));

    parts.push(h('div.vl-group',
      h('div.vl-group-title', '文字のスタイル', h('small.muted', 'タイトル・キャプション・テキストカード')),
      seg([['', '標準'], ...Object.entries(MOODS).map(([k, m]) => [k, m.label])], S.style || '', (v) => {
        S.style = v; changed({ timeline: false }); if (!player.playing) player.seek(player.t);
      }),
    ));

    const titleTa = h('textarea', {
      rows: 2, value: S.titleText, maxLength: 200,
      oninput: () => { S.titleText = titleTa.value; changed(); if (!player.playing) player.seek(Math.min(1.2, player.total)); },
    });
    parts.push(h('div.vl-group',
      h('label.vl-check', h('input', { type: 'checkbox', checked: S.titleOn, onchange: (e) => { S.titleOn = e.target.checked; changed(); player.seek(0); } }),
        h('span.vl-group-title', 'タイトルカード')),
      titleTa,
      h('div.vl-row-btns', h('small.hint', '1行目が大きな見出しになります'),
        h('button.btn.small', { onclick: () => { S.titleText = defaultTitleText(trip); titleTa.value = S.titleText; changed(); player.seek(Math.min(1.2, player.total)); } }, '旅行情報に戻す')),
    ));

    const endTa = h('textarea', {
      rows: 2, value: S.endText, maxLength: 200,
      oninput: () => { S.endText = endTa.value; changed(); if (!player.playing) player.seek(Math.max(0, player.total - 1.5)); },
    });
    parts.push(h('div.vl-group',
      h('label.vl-check', h('input', { type: 'checkbox', checked: S.endOn, onchange: (e) => { S.endOn = e.target.checked; changed(); player.seek(Math.max(0, player.total - 1.5)); } }),
        h('span.vl-group-title', 'エンディング')),
      endTa,
    ));

    // BGM
    const pickBgm = async () => {
      const [f] = await pickFiles({ accept: 'audio/*', multiple: false });
      if (!f) return;
      if (!f.type.startsWith('audio') && !/\.(mp3|m4a|aac|wav|ogg|oga|flac|opus)$/i.test(f.name)) { toast('音声ファイルを選んでください'); return; }
      if (f.size > 60e6) { toast('60MB 以下の音声ファイルを選んでください'); return; }
      vlog.bgm = f;
      vlog.bgmName = f.name;
      vlog.bgmBuiltin = null; vlog.bgmSeconds = null;
      changed({ timeline: false });
      renderInspector();
      toast('BGM を設定しました');
    };
    const useBuiltin = async (key, btn) => {
      if (bgmBusy) return;
      bgmBusy = true;
      if (btn) btn.classList.add('mv-busy');
      try {
        const sec = Math.max(10, Math.ceil(player.total) + 1);
        vlog.bgm = await renderBgm(key, sec);
        vlog.bgmName = bgmLabel(key);
        vlog.bgmBuiltin = key; vlog.bgmSeconds = sec;
        if (disposed) return;
        changed({ timeline: false });
        renderInspector();
        toast(`${bgmLabel(key)}を設定しました`);
      } catch (e) {
        console.error(e);
        toast(e.message || 'BGM を作れませんでした');
      } finally {
        bgmBusy = false;
        btn?.classList.remove('mv-busy');
      }
    };
    const builtinRow = h('div.mv-bgm-builtin',
      h('span.mv-bgm-label', '内蔵BGM'),
      Object.entries(BGM_TRACKS).map(([k, t]) => {
        const b = h('button.mv-chip' + (vlog.bgmBuiltin === k && vlog.bgm ? '.active' : ''), {
          type: 'button', title: t.desc, 'aria-pressed': String(vlog.bgmBuiltin === k && !!vlog.bgm),
          onclick: () => useBuiltin(k, b),
        }, t.label);
        return b;
      }),
    );
    const mismatch = vlog.bgm && vlog.bgmBuiltin && vlog.bgmSeconds && Math.abs(vlog.bgmSeconds - 1 - player.total) > 2;
    const bgmRow = vlog.bgm
      ? h('div.vl-bgm', h('span.vl-bgm-icon', icon('music', 16)), h('span.vl-bgm-name', vlog.bgmName || 'BGM'),
        h('button.btn.small', { onclick: pickBgm }, vlog.bgmBuiltin ? '自分の曲' : '変更'),
        h('button.icon-btn.vl-danger', { onclick: () => { vlog.bgm = null; vlog.bgmName = ''; vlog.bgmBuiltin = null; vlog.bgmSeconds = null; changed({ timeline: false }); renderInspector(); }, 'aria-label': 'BGM を外す', title: '外す' }, icon('trash', 16)))
      : h('button.btn.vl-bgm-pick', { onclick: pickBgm }, icon('music', 16), '自分の曲を選ぶ');
    const fitRow = mismatch
      ? h('div.mv-bgm-fit', h('small.hint', '動画の長さが変わりました'),
        h('button.btn.small', { onclick: (e) => useBuiltin(vlog.bgmBuiltin, e.currentTarget) }, '長さを合わせる'))
      : null;
    const bgmVol = slider({
      label: 'BGM 音量', value: Math.round(S.bgmVolume * 100), min: 0, max: 100, step: 1, unit: '%',
      onInput: (v) => { S.bgmVolume = Math.max(0, Math.min(100, Math.round(v))) / 100; scheduleSave(); return Math.round(S.bgmVolume * 100); },
    });
    parts.push(h('div.vl-group',
      h('div.vl-group-title', 'BGM', h('small.muted', 'ループ再生・最後はフェードアウト')),
      builtinRow,
      bgmRow,
      fitRow,
      vlog.bgm ? bgmVol.el : null,
    ));

    const vVol = slider({
      label: '動画の音量', value: Math.round(S.videoVolume * 100), min: 0, max: 100, step: 1, unit: '%',
      onInput: (v) => { S.videoVolume = Math.max(0, Math.min(100, Math.round(v))) / 100; scheduleSave(); return Math.round(S.videoVolume * 100); },
    });
    vVol.el.classList.toggle('disabled', !S.keepAudio);
    parts.push(h('div.vl-group',
      h('label.vl-check', h('input', {
        type: 'checkbox', checked: S.keepAudio,
        onchange: (e) => { S.keepAudio = e.target.checked; vVol.el.classList.toggle('disabled', !S.keepAudio); scheduleSave(); },
      }), h('span.vl-group-title', '動画の元の音声を使う')),
      vVol.el,
    ));

    const mime = pickMime();
    const [W, H] = ASPECTS[S.aspect];
    parts.push(h('p.hint.vl-export-hint',
      canExport()
        ? `書き出し: ${W}×${H} / ${mime ? (mime.includes('mp4') ? 'MP4' : 'WebM') : '既定形式'}（実時間で録画します）`
        : 'このブラウザは動画の書き出しに対応していません（プレビューのみ利用できます）'));
    return parts;
  }

  function renderInspector() {
    const c = selected();
    if (!c && panel === 'clip') panel = 'settings';
    tabClip.classList.toggle('active', panel === 'clip');
    tabSet.classList.toggle('active', panel === 'settings');
    tabClip.disabled = !c;
    if (panel === 'clip' && c) inspBody.replaceChildren(...clipPanel(c));
    else inspBody.replaceChildren(...(vlog.clips.length ? [] : [h('p.hint.vl-tip', 'タイムラインのクリップを選ぶと、トリミングやキャプションを編集できます。')]), ...settingsPanel());
  }

  // ---- 書き出し ----
  async function doExport() {
    if (exportHandle && exportTrack.recorder) return;
    if (!player.total) { toast('タイムラインが空です'); return; }
    await save();
    exportHandle = runExport({ player, vlog, tripId, track: exportTrack });
  }

  // ---- キーボード ----
  const onKey = (e) => {
    if (e.code !== 'Space' || e.repeat) return;
    const t = e.target;
    if (t.closest?.('input,textarea,select,button,[role=button]') || document.querySelector('.overlay')) return;
    e.preventDefault();
    player.toggle();
  };
  document.addEventListener('keydown', onKey);

  // ---- 素材の変化（アルバムへの保存など）に追従 ----
  let mediaReload = null;
  const unsub = onChange((store) => {
    if (store !== 'media' || disposed) return;
    clearTimeout(mediaReload);
    mediaReload = setTimeout(async () => {
      if (disposed) return;
      media = (await db.byTrip('media', tripId)).sort(byTaken);
      mediaMap = new Map(media.map((m) => [m.id, m]));
      const before = vlog.clips.length;
      vlog.clips = vlog.clips.filter(alive);
      if (vlog.clips.length !== before) { if (!selected()) selectedId = null; changed(); renderInspector(); }
      else player.setData(vlog, mediaMap);
      renderBin();
    }, 300);
  });

  // ---- 初期描画 ----
  player.setData(vlog, mediaMap);
  changed();
  if (!missing) { dirty = false; clearTimeout(saveTimer); saveState.textContent = '保存済み'; saveState.classList.add('ok'); }
  renderInspector();
  renderBin();
  player.seek(0);
  if (justCreated === vlog.id) {
    justCreated = null;
    toast('ムービーができました！ ▶ で再生、気になるところは編集できます', 3600);
  }

  return () => {
    disposed = true;
    document.removeEventListener('keydown', onKey);
    unsub();
    clearTimeout(mediaReload);
    exportHandle?.cancel();
    save();
    player.destroy();
  };
}
