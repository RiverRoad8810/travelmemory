// 旅アルバム: 写真から 1080×1350 のページを自動で組むフォトブック
// ルート:
//   #/trip/:id/book          → いちばん新しいアルバム（無ければ作成画面）
//   #/trip/:id/book/new      → 作成画面（テーマを選ぶ）
//   #/trip/:id/book/:bookId  → ビューア（めくる・テーマ切り替え・ページ編集・書き出し）
// ページ構成は ./book/plan.js、描画は ./book/render.js、PDF は ./book/pdf.js。
import { db, uid, mediaURL } from '../db.js';
import { h, icon, modal, toast, confirmDialog, empty, field, fmtDate } from '../ui.js';
import { t, lang } from '../i18n.js';
import { shareFile, saveOrShare } from '../native.js';
import { planBook, planPicked, pageTypesFor, relayout, newPhotoPage, syncContents, checkPhotoDates, PAGE_LABELS, PAGE_CHOICES, isPhotoPage } from './book/plan.js';
import { makePdf } from './book/pdf.js';
import * as Render from './book/render.js';
import { THEMES } from './book/themes.js';

const R = { ...Render, THEMES };

const THUMB_SCALE = 0.35;
const CARD_SCALE = 0.3;
const SAVE_DELAY = 600;
/** そのページに載せられる写真の数 */
const MAX_PHOTOS = { cover: 1, day: 1, journal: 1, route: 3, summary: 2, back: 1, photo1: 1, photo2: 2, photo3: 3, photo4: 4, photo5: 5, photo6: 6, photo9: 9 };
/** 編集できる文字 */
const TEXT_FIELDS = {
  cover: ['title', 'subtitle'], contents: ['title'], day: ['title', 'subtitle'], journal: ['text'],
  route: ['title'], summary: ['title'], back: ['text'], // 裏表紙のひと言は初期値なし（空なら何も描かない）
};
const TEXT_LABEL = { title: t('見出し'), subtitle: t('サブタイトル'), text: t('本文') };
const TEXT_LABEL_BY_TYPE = { cover: { subtitle: t('地名') }, day: { title: t('見出し（地名など）') } };

const safeName = (s) => String(s || t('旅アルバム')).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

export default {
  id: 'book',
  title: t('旅アルバム'),
  icon: 'album',

  async render(root, ctx) {
    const { trip, tripId } = ctx;
    const base = `#/trip/${tripId}`;
    let disposed = false;
    const cleanups = [];
    const modals = new Set();
    const openModal = (opts) => {
      const m = modal({ ...opts, onClose: () => { modals.delete(m); opts.onClose?.(); } });
      modals.add(m);
      return m;
    };

    root.replaceChildren(h('div.bk-loading', { 'aria-hidden': 'true' }, h('div.skeleton.bk-sk-head'), h('div.skeleton.bk-sk-page')));

    const [media, plans, entries, expenses, books] = await Promise.all([
      db.byTrip('media', tripId), db.byTrip('plans', tripId), db.byTrip('entries', tripId),
      db.byTrip('expenses', tripId), db.byTrip('books', tripId),
    ]);
    if (disposed) return () => {};
    const images = media.filter((m) => m.type === 'image').sort((a, b) => (a.takenAt || '').localeCompare(b.takenAt || ''));
    const mediaById = new Map(media.map((m) => [m.id, m]));
    books.sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''));
    const plan = (wish = null) => planBook({ trip, media, plans, entries, expenses, pages: wish }); // wish: ページ数の指定（null = おまかせ）
    // pages: 全ページ（クラシックの写真ページが、その章の地名を日の扉から引くのに使う）
    const renderCtx = (theme, i, count, scale, pages) => ({ theme, trip, mediaById, pageNumber: i + 1, pageCount: count, scale, pages });

    // ---- 写真の撮影日と旅の日付が合わないときの注意（タップしたときだけ旅の日付を直す） ----
    const TILDE = lang === 'ja' ? '〜' : ' – ';
    const rangeText = (a, b) => (!a ? '' : a === b ? fmtDate(a, 'ymd') : `${fmtDate(a, 'ymd')}${TILDE}${fmtDate(b, a.slice(0, 4) === b.slice(0, 4) ? 'md' : 'ymd')}`);
    const noticeKey = (c) => `tm-bk-date:${tripId}:${c.tripStart}|${c.tripEnd}|${c.photoStart}|${c.photoEnd}`;
    /** 注意カード。合っていれば null。onFixed は旅の日付を直したあとに呼ぶ */
    function dateNotice({ dismissible = false, onFixed } = {}) {
      const c = checkPhotoDates({ trip, media });
      if (!c.mismatch) return null;
      if (dismissible) { try { if (localStorage.getItem(noticeKey(c))) return null; } catch { /* 使えなくても表示する */ } }
      const photos = rangeText(c.photoStart, c.photoEnd);
      const msg = c.noDates
        ? t('旅の日付が入っていません。写真の撮影日（{photos}）を旅の日付にできます', { photos })
        : t('写真の撮影日（{photos}）と旅の日付（{trip}）が違います', { photos, trip: rangeText(c.tripStart, c.tripEnd) });
      const fixBtn = h('button.btn.small', { type: 'button', onclick: fix }, icon('clock', 16), t('旅の日付を写真に合わせる'));
      const card = h('div.bk-notice', { role: 'status' },
        h('span.bk-notice-icon', icon('warning', 20)),
        h('div.bk-notice-text', h('strong', msg), h('small.muted', t('アルバムの日付は、いまは写真の撮影日で表示しています。')), h('div.bk-notice-actions', fixBtn)),
        dismissible ? h('button.icon-btn.bk-notice-close', { type: 'button', 'aria-label': t('この注意を閉じる'), title: t('閉じる'), onclick: () => {
          try { localStorage.setItem(noticeKey(c), '1'); } catch { /* 保存できなくても閉じる */ }
          card.remove();
        } }, icon('close', 18)) : null);
      async function fix() {
        fixBtn.disabled = true;
        try {
          trip.startDate = c.photoStart; trip.endDate = c.photoEnd;
          await db.put('trips', trip);
          await ctx.refreshTrip();
          card.remove();
          toast(t('旅の日付を {range} にしました', { range: rangeText(c.photoStart, c.photoEnd) }));
          await onFixed?.();
        } catch (e) { console.error(e); toast(t('旅の日付を変えられませんでした')); fixBtn.disabled = false; }
      }
      return card;
    }

    const sub = ctx.sub;
    if (!sub && books.length) { location.replace(`${base}/book/${books[0].id}`); return () => {}; }
    if (sub && sub !== 'new') {
      const book = books.find((b) => b.id === sub);
      if (!book) { toast(t('アルバムが見つかりませんでした')); location.replace(`${base}/works`); return () => {}; }
      await viewer(book);
    } else {
      await createScreen();
    }

    return () => {
      disposed = true;
      for (const fn of cleanups.splice(0)) { try { fn(); } catch (e) { console.error(e); } }
      for (const m of [...modals]) m.close();
      try { R.clearImageCache?.(); } catch { /* なし */ }
    };

    // ================= 作成画面 =================
    async function createScreen() {
      const head = h('div.bk-head',
        h('a.bk-back', { href: `${base}/works` }, icon('back', 18), t('作品')),
        h('h2.bk-title', t('旅アルバムをつくる')));
      if (!images.length) {
        root.replaceChildren(head, empty('album', t('写真がまだありません'), t('旅の写真を追加すると、おしゃれなアルバムを自動で作れます。'),
          h('a.btn.primary', { href: `${base}/album` }, icon('album'), t('アルバムに写真を追加しよう'))));
        return;
      }
      const pages = plan();
      let theme = R.THEMES[0].id;
      const cards = R.THEMES.map((t) => {
        const canvas = h('canvas.bk-theme-canvas', { width: Math.round(1080 * CARD_SCALE), height: Math.round(1350 * CARD_SCALE), 'aria-hidden': 'true' });
        const card = h('button.bk-theme-card', { type: 'button', 'aria-pressed': String(t.id === theme), onclick: () => select(t.id) },
          h('span.bk-theme-thumb.skeleton', canvas),
          h('span.bk-theme-text', h('strong', t.name), t.desc ? h('small.muted', t.desc) : null),
          h('span.bk-theme-check', icon('check', 16)));
        card.dataset.theme = t.id;
        return { t, card, canvas };
      });
      function select(id) {
        theme = id;
        for (const c of cards) c.card.setAttribute('aria-pressed', String(c.t.id === id));
      }
      const nPages = pages.length;
      // ページ数: おまかせ（写真の量に合わせる）か、12 / 16 / 24 / 32 ページ
      let wish = null;
      const lead = h('p.bk-lead.muted');
      const sizeNote = h('p.bk-size-note', { 'aria-live': 'polite' }); // 選んだ数にならないときだけ、ボタンのすぐ下に出す
      // 写真: おまかせ（全部から自動で選ぶ）か、自分で選ぶ（選んだ写真を全部載せる・ページ数は枚数から）
      let picked = null; // 自分で選んだ写真の id（Set）。null = おまかせ
      let pickedPlan = null;
      const pickPlan = () => (pickedPlan ||= planPicked({ trip, media, plans, entries, expenses, picked: [...picked] }));
      const showLead = () => {
        if (picked) {
          const r = pickPlan();
          lead.textContent = t('選んだ{n}枚で、{pages}ページのアルバムを作ります。あとから写真やレイアウトを変えられます。', { n: picked.size, pages: r.pages.length });
          sizeNote.textContent = r.missing ? t('選んだ写真が多いため、{n}枚は載りません。', { n: r.missing }) : '';
          pickInfo.replaceChildren(h('span', t('{n}枚を選択中', { n: picked.size })), h('button.btn.small', { type: 'button', onclick: openPicker }, icon('edit', 14), t('選び直す')));
        } else {
          const n = wish ? plan(wish).length : nPages;
          lead.textContent = t('写真{n}枚から、{pages}ページのアルバムを自動で作ります。あとから写真やレイアウトを変えられます。', { n: images.length, pages: n });
          sizeNote.textContent = wish && n < wish ? t('写真が少ないため、{n}ページになります。', { n }) : '';
          pickInfo.replaceChildren();
        }
        sizeHead.hidden = sizeChips.hidden = !!picked;
        go.disabled = !!picked && !picked.size;
      };
      const pickInfo = h('div.bk-pick-info', { 'aria-live': 'polite' });
      const sourceChips = h('div.bk-chips.bk-source', { role: 'radiogroup', 'aria-label': t('写真') },
        [['auto', t('おまかせ')], ['pick', t('自分で選ぶ')]].map(([k, label]) => h('button.bk-chip', {
          type: 'button', role: 'radio', 'aria-checked': String(k === 'auto'), dataset: { k },
          onclick: () => (k === 'auto' ? setPicked(null) : openPicker()),
        }, label)));
      function setPicked(set) {
        picked = set; pickedPlan = null;
        for (const c of sourceChips.children) c.setAttribute('aria-checked', String(c.dataset.k === (set ? 'pick' : 'auto')));
        showLead();
      }
      /** 写真を選ぶ画面（日ごと）。最初はいまの選択、無ければお気に入りだけ */
      function openPicker() {
        const sel = new Set(picked || images.filter((m) => m.favorite).map((m) => m.id));
        const count = h('span.bk-pick-count');
        const items = new Map();
        const paint = () => {
          for (const [id, b] of items) {
            const on = sel.has(id);
            b.setAttribute('aria-pressed', String(on));
            b.querySelector('.bk-pick-on')?.remove();
            if (on) b.append(h('span.bk-pick-on', icon('check', 14)));
          }
          count.textContent = t('{n}枚を選択中', { n: sel.size });
        };
        const byDay = new Map();
        const ymd = (iso) => { const d = iso ? new Date(iso) : null; return d && !isNaN(d) ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : ''; };
        for (const m of images) { const d = ymd(m.takenAt); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(m); }
        const sections = [...byDay].map(([d, list]) => h('section.bk-pick-day',
          h('h4.bk-pick-head', d ? fmtDate(d, 'md') : t('日付なし')),
          h('div.bk-pick', list.map((m) => {
            const b = h('button.bk-pick-item', { type: 'button', 'aria-label': m.caption || t('写真'), onclick: () => { sel.has(m.id) ? sel.delete(m.id) : sel.add(m.id); paint(); } },
              h('img', { src: mediaURL(m, 'thumb'), alt: '', loading: 'lazy' }));
            items.set(m.id, b);
            return b;
          }))));
        const bulk = (fn) => () => { sel.clear(); for (const m of images) if (fn(m)) sel.add(m.id); paint(); };
        const tools = h('div.bk-pick-tools',
          h('button.btn.small', { type: 'button', onclick: bulk(() => true) }, t('すべて選ぶ')),
          h('button.btn.small', { type: 'button', onclick: bulk(() => false) }, t('すべて外す')),
          h('button.btn.small', { type: 'button', onclick: bulk((m) => m.favorite) }, icon('heart', 14), t('お気に入りだけ')),
          count);
        paint();
        openModal({
          title: t('アルバムに載せる写真を選ぶ'), wide: true,
          content: h('div.bk-picker', h('p.muted.bk-pick-lead', t('選んだ写真はすべてアルバムに載ります。')), tools, ...sections),
          actions: [
            { label: t('キャンセル') },
            { label: t('決定'), primary: true, onClick: () => { if (!sel.size) { toast(t('写真を1枚以上選んでください')); return false; } setPicked(new Set(sel)); } },
          ],
        });
      }
      const sizeHead = h('h3.bk-sub', t('ページ数'));
      const sizeChips = h('div.bk-chips.bk-size', { role: 'radiogroup', 'aria-label': t('ページ数') },
        [null, ...PAGE_CHOICES].map((v) => h('button.bk-chip', {
          type: 'button', role: 'radio', 'aria-checked': String(v === wish),
          onclick: (e) => {
            wish = v;
            for (const c of sizeChips.children) c.setAttribute('aria-checked', String(c === e.currentTarget));
            showLead();
          },
        }, v ? t('{n}ページ', { n: v }) : t('おまかせ'))));
      const go = h('button.btn.primary.bk-make', { type: 'button', onclick: make }, icon('sparkle'), t('アルバムをつくる'));
      showLead();
      root.replaceChildren(
        head,
        dateNotice({ onFixed: () => { if (!disposed) createScreen(); } }),
        lead,
        h('h3.bk-sub', t('デザインを選ぶ')),
        h('div.bk-theme-cards', { role: 'group', 'aria-label': t('デザイン') }, cards.map((c) => c.card)),
        h('h3.bk-sub', t('写真')),
        sourceChips,
        pickInfo,
        sizeHead,
        sizeChips,
        sizeNote,
        h('div.bk-make-row', go),
      );
      async function make() {
        go.disabled = true;
        try {
          const now = new Date().toISOString();
          const book = { id: uid(), tripId, title: trip.title || t('旅アルバム'), theme, pages: picked ? pickPlan().pages : plan(wish), createdAt: now, updatedAt: now };
          await db.put('books', book);
          location.replace(`${base}/book/${book.id}`);
        } catch (e) {
          console.error(e); toast(t('アルバムを作れませんでした')); go.disabled = false;
        }
      }
      // 表紙の見本を順に描く
      for (const c of cards) {
        if (disposed) return;
        try {
          await R.prepareTheme(c.t.id);
          const tmp = document.createElement('canvas');
          await R.renderPage(tmp, pages[0], renderCtx(c.t.id, 0, nPages, CARD_SCALE, pages));
          if (disposed) return;
          copyCanvas(tmp, c.canvas);
          c.canvas.parentElement.classList.remove('skeleton');
        } catch (e) { console.error(e); }
      }
    }

    // ================= ビューア =================
    async function viewer(book) {
      if (!R.THEMES.some((t) => t.id === book.theme)) book.theme = R.THEMES[0].id;
      let current = 0;
      let gen = 0;            // テーマ変更・並べ替えで増やす（古い描画を捨てる）
      let slides = [];        // { el, canvas, level: 0 なし / 1 縮小 / 2 原寸, near }
      let busy = false;
      let saveTimer = null;

      // ---- 保存 ----
      const saveNow = () => {
        clearTimeout(saveTimer); saveTimer = null;
        book.updatedAt = new Date().toISOString();
        return db.put('books', book).catch((e) => { console.error(e); toast(t('保存できませんでした')); });
      };
      const scheduleSave = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, SAVE_DELAY); };
      cleanups.push(() => { if (saveTimer) saveNow(); });

      // ---- 画面 ----
      const titleEl = h('h2.bk-title', book.title);
      const themeChips = h('div.bk-chips', { role: 'radiogroup', 'aria-label': t('デザイン') }, R.THEMES.map((t) =>
        h('button.bk-chip', { type: 'button', role: 'radio', 'aria-checked': String(t.id === book.theme), dataset: { theme: t.id }, onclick: () => setTheme(t.id) }, t.name)));
      const strip = h('div.bk-strip', { tabindex: '0', 'aria-label': t('アルバムのページ'), 'aria-roledescription': t('カルーセル') });
      const count = h('span.bk-count', { 'aria-live': 'polite' });
      const prevBtn = h('button.icon-btn.bk-nav-btn', { type: 'button', 'aria-label': t('前のページ'), onclick: () => goTo(current - 1) }, icon('back', 22));
      const nextBtn = h('button.icon-btn.bk-nav-btn', { type: 'button', 'aria-label': t('次のページ'), onclick: () => goTo(current + 1) }, icon('forward', 22));
      root.replaceChildren(
        h('div.bk-head',
          h('a.bk-back', { href: `${base}/works` }, icon('back', 18), t('作品')),
          titleEl,
          h('button.icon-btn.bk-more', { type: 'button', 'aria-label': t('アルバムのメニュー'), title: t('メニュー'), onclick: bookMenu }, icon('more', 22))),
        dateNotice({ dismissible: true, onFixed: afterDateFix }),
        themeChips,
        h('div.bk-stage', strip,
          h('div.bk-nav', prevBtn, count, nextBtn)),
        h('div.bk-actions',
          h('button.btn', { type: 'button', onclick: () => openEditor(current) }, icon('edit'), t('このページを編集')),
          h('button.btn.primary', { type: 'button', onclick: sendCurrent }, icon('share'), t('画像で送る'))),
        h('div.bk-actions.bk-actions-sub',
          h('button.btn.small', { type: 'button', onclick: saveAll }, icon('download', 16), t('すべての画像を保存')),
          h('button.btn.small', { type: 'button', onclick: savePdf }, icon('download', 16), t('PDF で保存'))),
      );

      // ---- スライド ----
      const io = new IntersectionObserver((list) => {
        for (const e of list) { const s = slides.find((x) => x.el === e.target); if (s) s.near = e.isIntersecting; }
        pump();
      }, { root: strip, rootMargin: '0px 120% 0px 120%' });
      cleanups.push(() => io.disconnect());

      function buildStrip() {
        gen++;
        io.disconnect();
        slides = book.pages.map((p, i) => {
          const canvas = h('canvas.bk-canvas', { width: 108, height: 135, 'aria-hidden': 'true' });
          const el = h('div.bk-slide', { role: 'group', 'aria-label': t('{n} / {total}ページ: {label}', { n: i + 1, total: book.pages.length, label: PAGE_LABELS[p.type] || '' }) }, h('div.bk-paper.skeleton', canvas));
          io.observe(el);
          return { el, canvas, level: 0, near: Math.abs(i - current) <= 1 };
        });
        strip.replaceChildren(...slides.map((s) => s.el));
        current = Math.min(current, slides.length - 1);
        strip.scrollLeft = current * strip.clientWidth;
        updateCount();
        pump();
      }
      function invalidate(i) { if (slides[i]) slides[i].level = 0; }
      function invalidateAll() { gen++; slides.forEach((s) => { s.level = 0; }); }

      function updateCount() {
        count.textContent = `${current + 1} / ${book.pages.length}`;
        prevBtn.disabled = current <= 0;
        nextBtn.disabled = current >= book.pages.length - 1;
      }
      function goTo(i, smooth = true) {
        i = Math.max(0, Math.min(book.pages.length - 1, i));
        strip.scrollTo({ left: i * strip.clientWidth, behavior: smooth ? 'smooth' : 'auto' });
        current = i; updateCount(); pump();
      }
      let raf = 0;
      strip.addEventListener('scroll', () => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => {
          const w = strip.clientWidth || 1;
          const i = Math.max(0, Math.min(book.pages.length - 1, Math.round(strip.scrollLeft / w)));
          if (i !== current) { current = i; updateCount(); pump(); }
        });
      }, { passive: true });
      const onKey = (e) => {
        if (document.querySelector('.overlay') || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) return;
        if (e.key === 'ArrowRight') { e.preventDefault(); goTo(current + 1); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); goTo(current - 1); }
      };
      document.addEventListener('keydown', onKey);
      cleanups.push(() => document.removeEventListener('keydown', onKey));
      let resizeTimer = 0;
      const onResize = () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { strip.scrollLeft = current * strip.clientWidth; if (slides[current]) slides[current].level = Math.min(slides[current].level, 1); pump(); }, 200); };
      window.addEventListener('resize', onResize);
      cleanups.push(() => window.removeEventListener('resize', onResize));

      // 描画の順番: 今のページを原寸 → 前後 → 見えそうなページを縮小で
      function nextJob() {
        const s = slides[current];
        if (s && s.level < 2) return { i: current, level: 2 };
        const order = slides.map((_, i) => i).sort((a, b) => Math.abs(a - current) - Math.abs(b - current));
        for (const i of order) {
          const x = slides[i];
          if (x.level < 1 && (x.near || Math.abs(i - current) <= 1)) return { i, level: 1 };
        }
        return null;
      }
      async function pump() {
        if (busy || disposed) return;
        busy = true;
        try {
          await R.prepareTheme(book.theme);
          for (let job = nextJob(); job && !disposed; job = nextJob()) {
            const myGen = gen, s = slides[job.i], page = book.pages[job.i];
            const full = Math.min(1, Math.max(THUMB_SCALE, (s.el.clientWidth || 360) * (window.devicePixelRatio || 1) / 1080));
            const scale = job.level === 2 ? full : THUMB_SCALE;
            s.level = job.level; // 描画中に同じページを重ねて頼まない
            try {
              const tmp = document.createElement('canvas');
              await R.renderPage(tmp, page, renderCtx(book.theme, job.i, book.pages.length, scale, book.pages));
              if (disposed) return;
              if (myGen !== gen || slides[job.i] !== s) continue; // テーマ変更などで古くなった
              copyCanvas(tmp, s.canvas);
              s.canvas.parentElement.classList.remove('skeleton');
            } catch (e) { console.error(e); }
            await nextFrame();
          }
        } finally { busy = false; }
        if (!disposed && nextJob()) pump();
      }

      async function setTheme(id) {
        if (id === book.theme) return;
        book.theme = id;
        for (const c of themeChips.children) c.setAttribute('aria-checked', String(c.dataset.theme === id));
        scheduleSave();
        invalidateAll();
        pump();
      }

      // ---- メニュー（名前・作り直す・削除） ----
      function bookMenu() {
        const item = (ic, label, sub2, fn, cls = '') => h('button.menu-item' + cls, { type: 'button', onclick: () => { m.close(); fn(); } },
          icon(ic, 20), h('span', label, sub2 ? h('small.muted', sub2) : null));
        const m = openModal({
          title: book.title,
          content: h('div.menu-list',
            item('edit', t('名前を変える'), null, rename),
            item('sparkle', t('作り直す'), t('今の写真からページを組み直します'), regenerate),
            item('trash', t('アルバムを削除'), t('写真は残ります'), removeBook, '.bk-danger')),
        });
      }
      function rename() {
        const inp = h('input', { type: 'text', value: book.title, maxLength: 60 });
        openModal({
          title: t('名前を変える'), content: field(t('アルバムの名前'), inp),
          actions: [{ label: t('キャンセル') }, {
            label: t('変更する'), primary: true, onClick: () => {
              book.title = inp.value.trim() || trip.title || t('旅アルバム');
              titleEl.textContent = book.title; saveNow();
            },
          }],
        });
      }
      /** 旅の日付を直したあと: 作り直すか聞く。作り直さないなら表紙・裏表紙の期間だけ更新して描き直す */
      async function afterDateFix() {
        if (disposed) return;
        if (await confirmDialog(t('アルバムを作り直しますか？ 新しい日付でページを組み直します（手で変えた内容は元に戻ります）。'), { okLabel: t('作り直す'), danger: false })) {
          book.pages = plan(); current = 0;
          await saveNow(); buildStrip(); toast(t('作り直しました'));
          return;
        }
        const range = checkPhotoDates({ trip, media }).range;
        for (const p of book.pages) if (p.type === 'cover' || p.type === 'back') p.meta = { ...(p.meta || {}), dateRange: range };
        await saveNow(); invalidateAll(); pump();
      }
      async function regenerate() {
        if (!(await confirmDialog(t('アルバムを作り直しますか？ 手で変えたページの内容は元に戻ります。'), { okLabel: t('作り直す') }))) return;
        book.pages = plan(); current = 0;
        await saveNow(); buildStrip(); toast(t('作り直しました'));
      }
      async function removeBook() {
        if (!(await confirmDialog(t('アルバム「{title}」を削除しますか？（写真は残ります）', { title: book.title })))) return;
        clearTimeout(saveTimer); saveTimer = null;
        await db.delete('books', book.id);
        toast(t('削除しました'));
        location.replace(`${base}/works`);
      }

      // ---- 書き出し ----
      const fileBase = () => safeName(book.title);
      async function pageBlob(i, opts) {
        await R.prepareTheme(book.theme);
        return R.renderPageBlob(book.pages[i], renderCtx(book.theme, i, book.pages.length, 1, book.pages), opts);
      }
      async function sendCurrent() {
        try {
          const blob = await pageBlob(current, { type: 'image/jpeg', quality: 0.92, scale: 1 });
          const r = await shareFile(blob, `${fileBase()}-${String(current + 1).padStart(2, '0')}.jpg`, { title: book.title });
          if (r === 'saved') toast(t('画像を保存しました'));
        } catch (e) { console.error(e); toast(t('画像を作れませんでした')); }
      }
      /** 進み具合の表示。戻り値の cancelled() で中止を確認 */
      function progress(title) {
        let stop = false;
        const bar = h('div.bk-progress-bar');
        const label = h('p.bk-progress-label', t('準備しています…'));
        const m = openModal({
          title, content: h('div.bk-progress', h('div.bk-progress-track', bar), label),
          actions: [{ label: t('中止'), onClick: () => { stop = true; } }],
          onClose: () => { stop = true; },
        });
        return {
          set(done, total, text) { bar.style.width = `${Math.round((done / total) * 100)}%`; label.textContent = text || `${done} / ${total}`; },
          cancelled: () => stop || disposed,
          close: () => { stop = true; m.close(); },
        };
      }
      async function saveAll() {
        const n = book.pages.length;
        const pr = progress(t('すべての画像を保存'));
        try {
          for (let i = 0; i < n; i++) {
            if (pr.cancelled()) { toast(t('中止しました')); return; }
            pr.set(i, n, t('{n} / {total} ページ目を保存しています', { n: i + 1, total: n }));
            const blob = await pageBlob(i, { type: 'image/jpeg', quality: 0.92, scale: 1 });
            if (pr.cancelled()) { toast(t('中止しました')); return; }
            await saveOrShare(blob, `${fileBase()}-${String(i + 1).padStart(2, '0')}.jpg`, { title: book.title });
          }
          pr.set(n, n); pr.close(); toast(t('{n}枚の画像を保存しました', { n }));
        } catch (e) { console.error(e); pr.close(); toast(t('保存できませんでした')); }
      }
      async function savePdf() {
        const n = book.pages.length;
        const pr = progress(t('PDF で保存'));
        try {
          const blobs = [];
          for (let i = 0; i < n; i++) {
            if (pr.cancelled()) { toast(t('中止しました')); return; }
            pr.set(i, n + 1, t('{n} / {total} ページ目を作っています', { n: i + 1, total: n }));
            blobs.push(await pageBlob(i, { type: 'image/jpeg', quality: 0.88, scale: 1 }));
          }
          if (pr.cancelled()) { toast(t('中止しました')); return; }
          pr.set(n, n + 1, t('PDF にまとめています'));
          const pdf = await makePdf(blobs, { widthPt: 576, heightPt: 720, title: book.title });
          if (pr.cancelled()) { toast(t('中止しました')); return; }
          pr.close();
          await saveOrShare(pdf, `${fileBase()}.pdf`, { title: book.title });
          toast(t('PDF を保存しました'));
        } catch (e) { console.error(e); pr.close(); toast(t('PDF を作れませんでした')); }
      }

      // ---- ページ編集 ----
      function changed(i, { structure = false } = {}) {
        if (structure) { syncContents(book.pages); scheduleSave(); buildStrip(); return; }
        // 目次は日の扉のタイトルを使うので、扉を変えたら目次も描き直す
        if (book.pages[i]?.type === 'day') {
          syncContents(book.pages); invalidate(book.pages.findIndex((p) => p.type === 'contents'));
          // クラシックは写真ページにも章の地名を出すので、次の扉までのページも描き直す
          for (let j = i + 1; j < book.pages.length && !['day', 'summary', 'back'].includes(book.pages[j].type); j++) invalidate(j);
        }
        // 目次の写真の小窓は章の最初の写真ページからも取るので、写真のページを変えたら目次も描き直す
        else if (book.pages[i]?.type !== 'contents') invalidate(book.pages.findIndex((p) => p.type === 'contents'));
        invalidate(i); scheduleSave(); pump();
      }

      function candidatesNear(page, exclude = []) {
        const ex = new Set([...(page.mediaIds || []), ...exclude]);
        const ref = (page.mediaIds || []).map((id) => mediaById.get(id)?.takenAt).find(Boolean)
          || (page.day ? page.day + 'T12:00:00' : '');
        const t = Date.parse(ref) || 0;
        return images.filter((m) => !ex.has(m.id))
          .sort((a, b) => Math.abs((Date.parse(a.takenAt) || 0) - t) - Math.abs((Date.parse(b.takenAt) || 0) - t))
          .map((m) => m.id);
      }

      function openEditor(i) {
        const page = book.pages[i];
        if (!page) return;
        const preview = h('canvas.bk-ed-canvas', { width: 216, height: 270, 'aria-hidden': 'true' });
        let previewTimer = 0, previewGen = 0;
        async function drawPreview() {
          const g = ++previewGen;
          try {
            await R.prepareTheme(book.theme);
            const tmp = document.createElement('canvas');
            await R.renderPage(tmp, book.pages[i], renderCtx(book.theme, i, book.pages.length, 0.4, book.pages));
            if (g === previewGen) copyCanvas(tmp, preview);
          } catch (e) { console.error(e); }
        }
        const refresh = () => { clearTimeout(previewTimer); previewTimer = setTimeout(drawPreview, 250); changed(i); };
        const body = h('div.bk-ed');
        let m = null;

        function reopen(j) { m?.close(); openEditor(j); }
        function draw() {
          const p = book.pages[i];
          const sections = [];
          // レイアウト
          const layouts = pageTypesFor(p);
          if (layouts.length) {
            sections.push(h('section.bk-ed-sec', h('h4', t('レイアウト')),
              h('div.bk-ed-chips', layouts.map((l) => h('button.bk-chip', {
                type: 'button', 'aria-pressed': String(l.current),
                onclick: () => {
                  if (l.current) return;
                  const fill = l.needs ? candidatesNear(p).slice(0, l.needs) : [];
                  if (l.needs && fill.length < l.needs) { toast(t('写真が足りません')); return; }
                  book.pages[i] = relayout(p, l.type, l.variant, { fill });
                  refresh(); draw();
                },
              }, l.label, l.needs ? h('small', t('+{n}枚', { n: l.needs })) : null)))));
          }
          // 写真
          const max = MAX_PHOTOS[p.type] || 0;
          if (max) {
            const tiles = (p.mediaIds || []).map((id, k) => photoTile(p, id, k));
            sections.push(h('section.bk-ed-sec', h('h4', t('写真')),
              tiles.length ? h('p.hint', t('写真の見せたい場所をタップ（ドラッグ）すると、切り抜く位置が変わります。')) : null,
              h('div.bk-ed-photos', tiles),
              (p.mediaIds || []).length < max && !isPhotoPage(p)
                ? h('button.btn.small', { type: 'button', onclick: async () => {
                  const id = await pickPhoto(p);
                  if (!id) return;
                  p.mediaIds = [...(p.mediaIds || []), id];
                  const md = mediaById.get(id); if (md?.caption?.trim()) p.captions = { ...(p.captions || {}), [id]: md.caption.trim() };
                  refresh(); draw();
                } }, icon('plus', 16), t('写真を追加'))
                : null));
          }
          // 文字
          const fields = TEXT_FIELDS[p.type] || [];
          if (fields.length) {
            sections.push(h('section.bk-ed-sec', h('h4', t('文字')), fields.map((k) => {
              const ctl = k === 'text'
                ? h('textarea', { rows: 4, value: p[k] || '', maxLength: 400 })
                : h('input', { type: 'text', value: p[k] || '', maxLength: 60 });
              ctl.addEventListener('input', () => { p[k] = ctl.value; refresh(); });
              return field(TEXT_LABEL_BY_TYPE[p.type]?.[k] || TEXT_LABEL[k], ctl, k === 'title' && !p[k] ? t('空欄ならデザインの標準の見出しになります') : null);
            })));
          }
          // ページの操作
          const fixed = p.type === 'cover' || p.type === 'back';
          const canUp = !fixed && i > 1, canDown = !fixed && i < book.pages.length - 2;
          sections.push(h('section.bk-ed-sec', h('h4', t('ページ')),
            h('div.bk-ed-ops',
              h('button.btn.small', { type: 'button', disabled: !canUp, onclick: () => move(-1) }, icon('back', 16), t('前へ@@並び')),
              h('button.btn.small', { type: 'button', disabled: !canDown, onclick: () => move(1) }, t('後ろへ'), icon('forward', 16)),
              h('button.btn.small', { type: 'button', disabled: p.type === 'back', onclick: addAfter }, icon('plus', 16), t('このあとに写真ページを追加')),
              h('button.btn.small.danger', { type: 'button', disabled: fixed, onclick: removePage }, icon('trash', 16), t('このページを削除')))));
          body.replaceChildren(
            h('div.bk-ed-top', h('div.bk-ed-preview', preview),
              h('div.bk-ed-info', h('strong', PAGE_LABELS[p.type] || ''), h('small.muted', t('{n} / {total} ページ', { n: i + 1, total: book.pages.length })))),
            ...sections);
        }

        function photoTile(p, id, k) {
          const md = mediaById.get(id);
          const [fx, fy] = p.focus?.[id] || [0.5, 0.5];
          const r = md?.width && md?.height ? md.width / md.height : 4 / 3;
          const dot = h('span.bk-focus-dot', { style: { left: `${fx * 100}%`, top: `${fy * 100}%` } });
          const img = h('img', { src: md ? mediaURL(md, 'thumb') : '', alt: md?.caption || '', draggable: false });
          const box = h('div.bk-focus', { style: { aspectRatio: String(r), maxWidth: `${Math.round(180 * r)}px` }, role: 'slider', tabindex: '0',
            'aria-label': t('切り抜く位置'), 'aria-valuetext': t('横 {x}%・縦 {y}%', { x: Math.round(fx * 100), y: Math.round(fy * 100) }) }, img, dot);
          const setFocus = (e) => {
            const rect = box.getBoundingClientRect();
            const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
            p.focus = { ...(p.focus || {}), [id]: [Math.round(x * 100) / 100, Math.round(y * 100) / 100] };
            dot.style.left = `${x * 100}%`; dot.style.top = `${y * 100}%`;
            box.setAttribute('aria-valuetext', t('横 {x}%・縦 {y}%', { x: Math.round(x * 100), y: Math.round(y * 100) }));
          };
          box.addEventListener('pointerdown', (e) => { box.setPointerCapture(e.pointerId); setFocus(e); });
          box.addEventListener('pointermove', (e) => { if (box.hasPointerCapture(e.pointerId)) setFocus(e); });
          box.addEventListener('pointerup', () => refresh());
          box.addEventListener('keydown', (e) => {
            const d = { ArrowLeft: [-0.05, 0], ArrowRight: [0.05, 0], ArrowUp: [0, -0.05], ArrowDown: [0, 0.05] }[e.key];
            if (!d) return;
            e.preventDefault(); e.stopPropagation();
            const [ox, oy] = p.focus?.[id] || [0.5, 0.5];
            const x = Math.max(0, Math.min(1, ox + d[0])), y = Math.max(0, Math.min(1, oy + d[1]));
            p.focus = { ...(p.focus || {}), [id]: [Math.round(x * 100) / 100, Math.round(y * 100) / 100] };
            dot.style.left = `${x * 100}%`; dot.style.top = `${y * 100}%`;
            refresh();
          });
          const cap = h('input', { type: 'text', value: p.captions?.[id] || '', maxLength: 40, placeholder: t('ひとこと（なくても大丈夫）') });
          cap.addEventListener('input', () => {
            const caps = { ...(p.captions || {}) };
            if (cap.value.trim()) caps[id] = cap.value; else delete caps[id];
            p.captions = caps; refresh();
          });
          const canRemove = !isPhotoPage(p);
          return h('div.bk-ed-photo',
            box,
            h('div.bk-ed-photo-side',
              field(t('写真 {n} のひとこと', { n: k + 1 }), cap),
              h('div.bk-ed-photo-ops',
                h('button.btn.small', { type: 'button', onclick: async () => {
                  const nid = await pickPhoto(p, id);
                  if (!nid || nid === id) return;
                  const ids = p.mediaIds.slice();
                  const j = ids.indexOf(nid);
                  if (j >= 0) ids[j] = id; // 同じページ内なら入れ替え
                  ids[k] = nid;
                  p.mediaIds = ids;
                  const caps = { ...(p.captions || {}) };
                  if (j < 0) { delete caps[id]; const md2 = mediaById.get(nid); if (md2?.caption?.trim()) caps[nid] = md2.caption.trim(); }
                  p.captions = caps;
                  if (p.focus) { const f = { ...p.focus }; if (j < 0) delete f[id]; p.focus = f; }
                  refresh(); draw();
                } }, icon('album', 16), t('入れ替え')),
                canRemove ? h('button.btn.small', { type: 'button', onclick: () => {
                  p.mediaIds = p.mediaIds.filter((x) => x !== id);
                  refresh(); draw();
                } }, icon('close', 16), t('外す')) : null)));
        }

        function move(d) {
          const j = i + d;
          if (j < 1 || j > book.pages.length - 2) return;
          [book.pages[i], book.pages[j]] = [book.pages[j], book.pages[i]];
          current = j;
          changed(j, { structure: true });
          reopen(j);
        }
        async function addAfter() {
          const p = book.pages[i];
          const id = await pickPhoto({ mediaIds: [], day: p.day }, null, t('追加する写真を選ぶ'));
          if (!id) return;
          const np = newPhotoPage([mediaById.get(id)], { day: p.day, dayIndex: p.dayIndex });
          const at = Math.min(i + 1, book.pages.length - 1); // 裏表紙より前
          book.pages.splice(at, 0, np);
          current = at;
          changed(at, { structure: true });
          reopen(at);
          toast(t('ページを追加しました'));
        }
        async function removePage() {
          if (!(await confirmDialog(t('このページを削除しますか？（写真は残ります）')))) return;
          book.pages.splice(i, 1);
          current = Math.min(i, book.pages.length - 1);
          m?.close();
          changed(current, { structure: true });
          toast(t('ページを削除しました'));
        }

        draw();
        m = openModal({
          title: t('ページを編集'), content: body, wide: true,
          actions: [{ label: t('完了'), primary: true }],
          onClose: () => { clearTimeout(previewTimer); previewGen++; },
        });
        m.el.classList.add('bk-ed-modal');
        // modal() は最初の入力欄にフォーカスする → スマホでキーボードが開かないよう外し、先頭を見せる
        setTimeout(() => {
          if (m.el.contains(document.activeElement)) document.activeElement.blur();
          const mb = m.el.querySelector('.modal-body'); if (mb) mb.scrollTop = 0;
        }, 60);
        drawPreview();
      }

      /** 旅の写真から 1 枚選ぶ（Promise<id | null>） */
      function pickPhoto(page, replacing = null, title = t('写真を選ぶ@@1枚')) {
        return new Promise((resolve) => {
          let picked = null;
          const grid = h('div.bk-pick', images.map((md) => {
            const on = (page.mediaIds || []).includes(md.id);
            return h('button.bk-pick-item', {
              type: 'button', 'aria-pressed': String(md.id === replacing), 'aria-label': md.caption || md.name || t('写真'),
              onclick: () => { picked = md.id; pm.close(); },
            }, h('img', { src: mediaURL(md, 'thumb'), alt: '', loading: 'lazy' }), on ? h('span.bk-pick-on', icon('check', 14)) : null);
          }));
          const pm = openModal({ title, content: grid, wide: true, onClose: () => resolve(picked) });
          // その日の写真が見えるようにスクロール
          const first = candidatesNear(page)[0];
          const idx = images.findIndex((x) => x.id === (replacing || first));
          if (idx > 3) setTimeout(() => grid.children[idx]?.scrollIntoView({ block: 'center' }), 50);
        });
      }

      buildStrip();
    }
  },
};

/** 一時キャンバスの絵を表示用キャンバスへ写す（描き途中を見せない） */
function copyCanvas(from, to) {
  if (!from.width || !from.height) return;
  to.width = from.width; to.height = from.height;
  to.getContext('2d').drawImage(from, 0, 0);
}
