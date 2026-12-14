// 旅行計画ビュー: 日程表 / 予算 / 持ち物リスト
import { db } from '../db.js';
import { h, icon, modal, field, formData, confirmDialog, toast, empty, fmtDate, tripDays, ymd, yen } from '../ui.js';
import { t } from '../i18n.js';
import { stayCard, activityCard } from './stay.js';
import {
  totalJPY, CARD_W, PAL, CARD_FOOTER_H, cardFont, serifFont, cardFontsReady, cardCanvas, panel, hline, frameLabel, cardIcon,
  fitText, wrapText, cardBackdrop, cardDecor, cardFooter, canvasToPNG, safeName, previewShare,
} from './money.js';

/** カテゴリ定義（slug は .pl-cat-<slug> クラス。色分けはせずアイコンで区別）。key は保存値（日本語のまま）で、表示は t(c.key)
 *  動的キー: '観光' '食事' '移動' '宿泊' '買い物' 'その他'（辞書 locales/<言語>/plan.js に登録済み） */
const CATS = [
  { key: '観光', slug: 'sight', icon: 'camera' }, // i18n-ok
  { key: '食事', slug: 'food', icon: 'food' }, // i18n-ok
  { key: '移動', slug: 'move', icon: 'train' }, // i18n-ok
  { key: '宿泊', slug: 'stay', icon: 'bed' }, // i18n-ok
  { key: '買い物', slug: 'shop', icon: 'bag' }, // i18n-ok
  { key: 'その他', slug: 'other', icon: 'tag' }, // i18n-ok
];
const catOf = (name) => CATS.find((c) => c.key === name) || CATS[CATS.length - 1];
/** カテゴリのアイコン（細い円の中にゴールドの線画） */
const catTile = (c, cls = '') => h(`span.pl-tile.pl-cat-${c.slug}${cls}`, { 'aria-hidden': 'true' }, icon(c.icon, cls ? 15 : 18));

/** 定番の持ち物（追加した時点の表示言語で保存する） */
const PACK_TEMPLATE = [
  t('パスポート/身分証'), t('財布'), t('現金'), t('クレジットカード'), t('スマホ'), t('スマホ充電器'), t('モバイルバッテリー'),
  t('着替え'), t('下着・靴下'), t('パジャマ'), t('洗面用具'), t('タオル'), t('常備薬'), t('保険証'), t('眼鏡・コンタクト'),
  t('折りたたみ傘'), t('エコバッグ'), t('チケット・予約確認書'),
];

const NO_TIME = '￿';
const sortItems = (a, b) =>
  (a.time || NO_TIME).localeCompare(b.time || NO_TIME) || (a.order ?? 0) - (b.order ?? 0);
const sortPack = (a, b) => (a.order ?? 0) - (b.order ?? 0);
const mapURL = (place) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(place);

/** その日のルート（時刻順）。同じ場所が続く場合はまとめる。2 か所未満なら null */
function routeURL(items) {
  const stops = [];
  for (const p of items) {
    const place = (p.place || '').trim();
    if (place && place !== stops[stops.length - 1]) stops.push(place);
  }
  if (stops.length < 2) return null;
  const origin = stops[0], destination = stops[stops.length - 1];
  let mid = stops.slice(1, -1);
  if (mid.length > 9) { // Google マップの経由地は最大 9 か所 → 均等に間引く
    const n = mid.length;
    mid = Array.from({ length: 9 }, (_, i) => mid[Math.round((i * (n - 1)) / 8)]);
  }
  let url = 'https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent(origin) + '&destination=' + encodeURIComponent(destination);
  if (mid.length) url += '&waypoints=' + mid.map(encodeURIComponent).join('%7C');
  return url + '&travelmode=transit';
}
const num = (v) => (v == null || v === '' || isNaN(Number(v)) ? 0 : Number(v));

// ================= しおり画像（canvas, 幅 1080px）=================
// 色は常にアイボリー × ゴールド（money.js の PAL）。写真は描かない。日ごとに、時刻とゴールドの線でつないだ線画アイコンのタイムライン。
const SH_P = 76, SH_IW = CARD_W - SH_P * 2;
const SH_MAX_H = 6000; // これを超えそうなら日ごとに分けて複数枚にする
const SH_BOTTOM = CARD_FOOTER_H + 28;
const LABEL_H = 50; // frameLabel の高さ

function shioriDates(trip, days) {
  if (!trip.startDate) return '';
  const year = trip.startDate.slice(0, 4);
  const range = trip.endDate && trip.endDate !== trip.startDate
    ? t('{start} 〜 {end}', { start: fmtDate(trip.startDate), end: fmtDate(trip.endDate) })
    : fmtDate(trip.startDate);
  const n = days.length;
  return n > 1
    ? t('{year}年 {range}・{nights}泊{days}日', { year, range, nights: n - 1, days: n })
    : t('{year}年 {range}・日帰り', { year, range });
}

/** 1 ページ目の見出し */
function shioriHeader(mg, trip, days) {
  mg.font = serifFont(76);
  const titleLines = wrapText(mg, trip.title || t('旅'), CARD_W - SH_P - 280, 3);
  mg.font = cardFont(500, 34);
  const destLines = trip.destination ? wrapText(mg, trip.destination, SH_IW - 56, 2) : [];
  const dates = shioriDates(trip, days);
  const hgt = 84 + LABEL_H + 36 + titleLines.length * 96 + 12 + destLines.length * 54 + (dates ? 56 : 0) + 48;
  return {
    h: hgt,
    draw(g, y) {
      cardDecor(g, CARD_W);
      y += 84;
      frameLabel(g, t('旅のしおり'), SH_P, y);
      y += LABEL_H + 36;
      g.fillStyle = PAL.text; g.font = serifFont(76);
      for (const l of titleLines) { g.fillText(l, SH_P, y + 76); y += 96; }
      y += 12;
      g.font = cardFont(500, 34); g.fillStyle = PAL.muted;
      destLines.forEach((l, i) => {
        if (!i) cardIcon(g, 'map', SH_P, y + 12, 36, PAL.accent, 1.6);
        g.fillText(l, SH_P + 56, y + 42); y += 54;
      });
      if (dates) {
        cardIcon(g, 'plan', SH_P, y + 14, 36, PAL.accent, 1.6);
        g.font = cardFont(500, 32); g.fillStyle = PAL.text;
        g.fillText(fitText(g, dates, SH_IW - 56), SH_P + 56, y + 44);
      }
    },
  };
}

/** 2 枚目以降の見出し（ページ番号はあとで決まるので draw 時に受け取る） */
function shioriSubHeader(trip) {
  return {
    h: 84 + LABEL_H + 24 + 64 + 28,
    draw(g, y, page, pages) {
      y += 84;
      frameLabel(g, t('旅のしおり（{page}/{pages}）', { page, pages }), SH_P, y);
      y += LABEL_H + 24;
      g.fillStyle = PAL.text; g.font = serifFont(52);
      g.fillText(fitText(g, trip.title || t('旅'), SH_IW), SH_P, y + 52);
    },
  };
}

/** 1 日分（枠のラベル + 日付の見出し + 予定のタイムライン） */
function shioriDay(mg, b) {
  const TX = 268, TW = SH_IW - TX - 36;
  const ICON_CX = SH_P + 200, ICON_R = 36;
  const rows = b.items.map((p) => {
    mg.font = cardFont(700, 36);
    const lines = wrapText(mg, p.title || '', TW, 3);
    const place = (p.place || '').trim();
    const inner = Math.max(76, lines.length * 50 + (place ? 46 : 0));
    return { p, lines, place, h: inner + 48 };
  });
  const cardH = rows.reduce((s, r) => s + r.h, 0) + 16;
  return {
    h: LABEL_H + 22 + cardH + 8 + 44,
    draw(g, y) {
      const w = frameLabel(g, b.label, SH_P, y);
      if (b.sub && !b.undated) {
        g.font = serifFont(38); g.fillStyle = PAL.text; g.textBaseline = 'middle';
        g.fillText(fitText(g, b.sub, SH_IW - w - 24), SH_P + w + 24, y + LABEL_H / 2 + 1);
        g.textBaseline = 'alphabetic';
      }
      y += LABEL_H + 22;
      panel(g, SH_P, y, SH_IW, cardH);
      // 行の位置（アイコンの中心）を先に求めて、ゴールドの縦線でつなぐ
      let ry = y + 8;
      const tops = rows.map((r) => { const top = ry + 24; ry += r.h; return top; });
      if (rows.length > 1) {
        g.save(); g.strokeStyle = PAL.gold; g.lineWidth = 2;
        g.beginPath(); g.moveTo(ICON_CX, tops[0] + 38); g.lineTo(ICON_CX, tops[tops.length - 1] + 38); g.stroke(); g.restore();
      }
      ry = y + 8;
      rows.forEach((r, i) => {
        if (i) hline(g, SH_P + TX, SH_P + SH_IW - 32, ry, PAL.border, 2);
        const top = tops[i];
        const c = catOf(r.p.category);
        // 時刻（明朝）
        g.font = serifFont(36); g.fillStyle = r.p.time ? PAL.text : PAL.muted;
        g.fillText(r.p.time || '--:--', SH_P + 32, top + 50);
        // カテゴリ: 細い金の円 + 線画アイコン
        g.beginPath(); g.arc(ICON_CX, top + 38, ICON_R, 0, Math.PI * 2);
        g.fillStyle = PAL.surface; g.fill();
        g.lineWidth = 2; g.strokeStyle = PAL.line; g.stroke();
        cardIcon(g, c.icon, ICON_CX - 19, top + 19, 38, PAL.accent, 1.6);
        // タイトル・場所
        g.font = cardFont(700, 36); g.fillStyle = PAL.text;
        let ty = top;
        for (const l of r.lines) { g.fillText(l, SH_P + TX, ty + 44); ty += 50; }
        if (r.place) {
          cardIcon(g, 'map', SH_P + TX - 2, ty + 10, 28, PAL.muted, 1.8);
          g.font = cardFont(500, 29); g.fillStyle = PAL.muted;
          g.fillText(fitText(g, r.place, TW - 40), SH_P + TX + 36, ty + 34);
        }
        ry += r.h;
      });
    },
  };
}

/** 持ち物のまとめ（2 列のチェックリスト） */
function shioriPacking(mg, packing) {
  const LIMIT = 30;
  const items = [...packing].sort(sortPack);
  const shown = items.slice(0, LIMIT);
  const more = items.length - shown.length;
  const nRows = Math.ceil(shown.length / 2);
  const cardH = 40 + nRows * 60 + (more ? 52 : 0);
  const checked = items.filter((p) => p.checked).length;
  return {
    h: LABEL_H + 22 + cardH + 8 + 44,
    draw(g, y) {
      const w = frameLabel(g, t('持ち物'), SH_P, y);
      g.font = cardFont(500, 30); g.fillStyle = PAL.muted; g.textBaseline = 'middle';
      g.fillText(fitText(g, t('準備OK {checked} / {total}', { checked, total: items.length }), SH_IW - w - 24), SH_P + w + 24, y + LABEL_H / 2 + 1);
      g.textBaseline = 'alphabetic';
      y += LABEL_H + 22;
      panel(g, SH_P, y, SH_IW, cardH);
      const colW = (SH_IW - 64) / 2;
      shown.forEach((p, i) => {
        const x = SH_P + 32 + (i % 2) * colW;
        const ry = y + 20 + Math.floor(i / 2) * 60;
        panel(g, x, ry + 13, 32, 32, { r: 7, fill: p.checked ? PAL.gold : PAL.surface, line: p.checked ? PAL.gold : PAL.line, lw: 2 });
        if (p.checked) cardIcon(g, 'check', x + 5, ry + 18, 22, PAL.surface, 3);
        g.font = cardFont(500, 30); g.fillStyle = p.checked ? PAL.muted : PAL.text;
        g.fillText(fitText(g, p.text, colW - 70), x + 50, ry + 40);
      });
      if (more) {
        g.font = cardFont(500, 28); g.fillStyle = PAL.muted;
        g.fillText(t('ほか {n} 件', { n: more }), SH_P + 32, y + 20 + nRows * 60 + 34);
      }
    },
  };
}

/**
 * しおり画像を作る。長いときは日ごとに区切って複数枚（各 ~6000px 以内）にする。
 * @returns {Promise<Blob[]>} PNG
 */
export async function drawShiori({ trip, days, buckets, packing = [] }) {
  await cardFontsReady();
  const { g: mg } = cardCanvas(1, 1);
  const head = shioriHeader(mg, trip, days);
  const sub = shioriSubHeader(trip);
  const blocks = buckets.filter((b) => b.items.length).map((b) => shioriDay(mg, b));
  if (packing.length) blocks.push(shioriPacking(mg, packing));

  // ページ分け（1 ブロックが単独で上限を超える場合はそのまま 1 枚にする）
  const pages = [{ head, blocks: [], h: head.h }];
  for (const b of blocks) {
    let pg = pages[pages.length - 1];
    if (pg.blocks.length && pg.h + b.h + SH_BOTTOM > SH_MAX_H) {
      pg = { head: sub, blocks: [], h: sub.h };
      pages.push(pg);
    }
    pg.blocks.push(b); pg.h += b.h;
  }

  const out = [];
  for (let i = 0; i < pages.length; i++) {
    const pg = pages[i];
    const H = pg.h + SH_BOTTOM;
    const { c, g } = cardCanvas(CARD_W, H);
    cardBackdrop(g, CARD_W, H);
    pg.head.draw(g, 0, i + 1, pages.length);
    let y = pg.head.h;
    for (const b of pg.blocks) { b.draw(g, y); y += b.h; }
    cardFooter(g, CARD_W, H - SH_BOTTOM);
    out.push(await canvasToPNG(c));
  }
  return out;
}

export default {
  id: 'plan',
  title: t('計画'),
  icon: 'plan',

  async render(root, ctx) {
    const { trip, tripId } = ctx;
    let [plans, packing, expenses] = await Promise.all([db.byTrip('plans', tripId), db.byTrip('packing', tripId), db.byTrip('expenses', tripId)]);
    const days = tripDays(trip);
    const today = ymd();
    let alive = true;
    let currentModal = null;

    const openModal = (opts) => {
      currentModal?.close();
      const m = modal({ ...opts, onClose: () => { if (currentModal === m) currentModal = null; opts.onClose?.(); } });
      currentModal = m;
      return m;
    };

    // ---------- DOM 骨格 ----------
    const itinSummary = h('span.pl-summary.muted');
    const itinEl = h('div.pl-days');
    const budgetEl = h('section.card.pl-card.pl-budget');

    const packCount = h('span.pl-count');
    const packBar = h('div.pl-bar', h('div.pl-bar-fill'));
    const packList = h('ul.pl-pack-list');
    const packInput = h('input', {
      type: 'text', placeholder: t('持ち物を追加（Enter）'), maxLength: 60, 'aria-label': t('持ち物を追加'),
      onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addPack(); } },
    });
    const packFoot = h('div.pl-pack-foot');

    // 画面の主役ボタン（予定がまだ無いときは空状態のボタンだけを出す）
    const addBtn = h('button.btn.primary', { onclick: () => editItem(null, defaultDate()) }, icon('plus'), t('予定を追加'));
    const shareBtn = h('button.btn.small.pl-share-btn', { onclick: () => shareShiori() }, icon('share', 14), t('しおりを画像で送る'));
    // イラスト風の地図（ホームからは開かないので、ここが入口）
    const mapBtn = h('a.btn.small.pl-map-btn', { href: `#/map/${tripId}` }, icon('map', 14), t('地図'));

    // 宿がまだ決まっていない旅には「宿泊先を探す」カードを出す（予定が変わるたびに出す・出さないを見直す）
    const staySlot = h('div.sy-slot');
    const renderStay = async () => { const el = await stayCard(trip, plans, renderStay); if (alive) staySlot.replaceChildren(el); };

    // 旅先の体験・チケット（KKday・広告リンク）。日程表の邪魔をしないよう下に置く
    const actSlot = h('div.sy-slot');
    const renderAct = () => actSlot.replaceChildren(activityCard(trip, renderAct));
    renderAct();

    root.append(staySlot, h('div.pl-layout',
      h('div.pl-main',
        h('div.section-head',
          h('div.pl-head-title', h('h2', t('日程表')), itinSummary),
          h('div.toolbar.pl-head-tools', shareBtn, mapBtn, addBtn),
        ),
        itinEl,
        actSlot,
      ),
      h('aside.pl-side',
        budgetEl,
        h('section.card.pl-card.pl-packing',
          h('div.pl-card-head', h('h3', t('持ち物リスト')), packCount),
          packBar,
          h('div.pl-pack-add', packInput,
            h('button.btn.pl-add-btn', { onclick: () => addPack(), 'aria-label': t('持ち物を追加'), title: t('追加') }, icon('plus'))),
          packList,
          packFoot,
        ),
      ),
    ));

    // ---------- 日程表 ----------
    function defaultDate() {
      if (!days.length) return '';
      return days.includes(today) ? today : days[0];
    }

    function buckets() {
      const list = days.map((d, i) => ({ date: d, n: i + 1, label: t('{n}日目', { n: i + 1 }), sub: fmtDate(d), items: [] }));
      const undated = { date: '', label: t('日付未定'), sub: days.length ? t('期間外・日付未定の予定') : '', items: [], undated: true };
      for (const p of plans) (list.find((b) => b.date === p.date) || undated).items.push(p);
      if (!days.length || undated.items.length) list.push(undated);
      for (const b of list) b.items.sort(sortItems);
      return list;
    }

    function renderItinerary() {
      const done = plans.filter((p) => p.done).length;
      renderStay();
      itinSummary.textContent = plans.length ? t('{n}件・完了 {done}', { n: plans.length, done }) : '';
      addBtn.hidden = !plans.length;
      shareBtn.hidden = !plans.length;
      if (!plans.length) {
        itinEl.replaceChildren(h('div.pl-empty',
          empty('plan', t('最初の予定を追加しよう'), t('行きたい場所や予約の時間を入れておくと、日ごとの日程表になります。'),
            h('button.btn.primary', { onclick: () => editItem(null, defaultDate()) }, icon('plus'), t('最初の予定を追加')))));
        return;
      }
      itinEl.replaceChildren(...buckets().map(renderDay));
    }

    function renderDay(b) {
      const subtotal = b.items.reduce((s, p) => s + num(p.cost), 0);
      const isToday = b.date && b.date === today;
      const route = b.undated ? null : routeURL(b.items);
      return h('section.pl-day' + (isToday ? '.today' : '') + (b.undated ? '.undated' : ''),
        h('header.pl-day-head',
          b.undated
            ? h('div.pl-day-title',
              h('strong.pl-day-date', b.label),
              b.sub ? h('span.muted.pl-day-sub', b.sub) : null)
            // 「DAY 1」は細い枠のラベル（装飾。大文字は CSS）。ホバーで「1日目」
            : h('div.pl-day-title',
              h('span.frame-label', { title: b.label }, `Day ${b.n}`), // i18n-ok
              h('strong.pl-day-date', b.sub),
              isToday ? h('span.chip.accent', t('今日')) : null,
            ),
          subtotal ? h('span.pl-day-cost', yen(subtotal)) : null,
        ),
        b.items.length
          ? h('ul.pl-items', b.items.map(renderItem))
          : h('button.pl-day-empty', { onclick: () => editItem(null, b.date) }, icon('plus', 16), t('この日の予定を追加')),
        route ? h('div.pl-route',
          h('a.pl-route-link', { href: route, target: '_blank', rel: 'noopener noreferrer' }, icon('map', 16), t('ルートを地図で見る')),
          h('span.hint', t('時刻順・電車などで Google マップを開きます'))) : null,
      );
    }

    function renderItem(p) {
      const c = catOf(p.category);
      const open = () => editItem(p);
      const hasCost = p.cost != null && p.cost !== '';
      return h(`li.pl-item.pl-cat-${c.slug}` + (p.done ? '.done' : ''),
        // 行のどこをタップしても編集（チェック・地図リンクは除く）
        { onclick: (e) => { if (!e.target.closest('a, .pl-check')) open(); } },
        h('label.pl-check', { title: t('完了') },
          h('input', {
            type: 'checkbox', checked: !!p.done, 'aria-label': t('{title} を完了にする', { title: p.title }),
            onchange: (e) => toggleDone(p, e.target.checked),
          })),
        h('div.pl-time' + (p.time ? '' : '.none'), p.time || '--:--'),
        h('span.pl-tile-wrap', { title: t(c.key) }, catTile(c)),
        h('div.pl-body', {
          role: 'button', tabIndex: 0, 'aria-label': t('{cat}「{title}」を編集', { cat: t(c.key), title: p.title }),
          onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); open(); } },
        },
          h('strong.pl-title', p.title),
          (p.place || hasCost) ? h('div.pl-meta',
            p.place ? h('span.pl-place', icon('map', 14), h('span', p.place)) : null,
            p.place ? h('a.pl-maplink', { href: mapURL(p.place), target: '_blank', rel: 'noopener noreferrer' }, t('地図で見る')) : null,
            hasCost ? h('span.pl-cost', yen(p.cost)) : null,
          ) : null,
          p.memo ? h('p.pl-memo', p.memo) : null,
        ),
      );
    }

    function rerenderPlans() {
      if (!alive) return;
      renderItinerary();
      renderBudget();
    }

    function upsertPlan(obj) {
      const i = plans.findIndex((x) => x.id === obj.id);
      if (i >= 0) plans[i] = obj; else plans.push(obj);
    }

    function nextOrder(date) {
      return plans.filter((p) => (p.date || '') === date).reduce((m, p) => Math.max(m, (p.order ?? 0) + 1), 0);
    }

    async function toggleDone(p, checked) {
      p.done = checked;
      await db.put('plans', p);
      rerenderPlans();
    }

    /** 同じ日・同じ時刻（時刻なし同士を含む）の予定の中で 1 つ上下に動かす */
    async function move(siblings, idx, dir) {
      const j = idx + dir;
      if (idx < 0 || j < 0 || j >= siblings.length) return;
      siblings.forEach((it, i) => { it.order = i; });
      [siblings[idx].order, siblings[j].order] = [j, idx];
      await Promise.all(siblings.map((it) => db.put('plans', it)));
      rerenderPlans();
    }

    async function removeItem(p) {
      if (!(await confirmDialog(t('「{title}」を削除しますか？', { title: p.title })))) return false;
      await db.delete('plans', p.id);
      plans = plans.filter((x) => x.id !== p.id);
      rerenderPlans();
      toast(t('削除しました'));
      return true;
    }

    function editItem(item, presetDate = '') {
      const it = item || {};
      // カテゴリ: アイコン + ラベルのチップ（値は hidden input に入れて formData で読む）
      const catInput = h('input', { type: 'hidden', name: 'category', value: catOf(it.category || '観光').key }); // i18n-ok
      const catChips = CATS.map((c) => h(`button.pl-cat-chip.pl-cat-${c.slug}`, {
        type: 'button', role: 'radio', dataset: { key: c.key },
        onclick: () => { catInput.value = c.key; syncCats(); },
      }, catTile(c, '.sm'), t(c.key)));
      const syncCats = () => catChips.forEach((b) => {
        const on = b.dataset.key === catInput.value;
        b.classList.toggle('on', on);
        b.setAttribute('aria-checked', on ? 'true' : 'false');
      });
      syncCats();

      // 並び順: 時刻順に並ぶので、同じ時刻（または時刻なし）の予定が複数あるときだけ上下に動かせる
      let orderCtl = null;
      if (item) {
        const group = () => plans.filter((x) => (x.date || '') === (it.date || '') && (x.time || '') === (it.time || '')).sort(sortItems);
        if (group().length > 1) {
          const upB = h('button.btn.small', { type: 'button', onclick: () => step(-1) }, icon('up', 14), t('上へ'));
          const downB = h('button.btn.small', { type: 'button', onclick: () => step(1) }, icon('down', 14), t('下へ'));
          const sync = () => {
            const g = group(); const i = g.findIndex((x) => x.id === item.id);
            upB.disabled = i <= 0; downB.disabled = i < 0 || i >= g.length - 1;
          };
          const step = async (dir) => { const g = group(); await move(g, g.findIndex((x) => x.id === item.id), dir); sync(); };
          sync();
          orderCtl = h('div.field.pl-order',
            h('span.field-label', t('並び順')),
            h('div.pl-order-btns', upB, downB),
            h('small.hint', it.time ? t('同じ時刻（{time}）の予定の中で並べ替えます', { time: it.time }) : t('時刻のない予定の中で並べ替えます')));
        }
      }

      let dateCtl = null;
      const curDate = item ? (it.date || '') : (presetDate || '');
      if (days.length) {
        const opts = days.map((d, i) => [d, t('{n}日目 {date}', { n: i + 1, date: fmtDate(d) })]);
        if (curDate && !days.includes(curDate)) opts.push([curDate, t('{date}（期間外）', { date: fmtDate(curDate) })]);
        opts.push(['', t('日付未定')]);
        dateCtl = h('select', { name: 'date' }, opts.map(([v, l]) => h('option', { value: v }, l)));
        dateCtl.value = curDate;
      }

      const form = h('div.form.pl-form',
        field(t('タイトル'), h('input', { type: 'text', name: 'title', value: it.title || '', placeholder: t('例: 清水寺を参拝'), maxLength: 100 })),
        h('div.row',
          dateCtl ? field(t('日付'), dateCtl) : null,
          field(t('時刻'), h('input', { type: 'time', name: 'time', value: it.time || '' })),
        ),
        field(t('場所'), h('input', { type: 'text', name: 'place', value: it.place || '', placeholder: t('例: 清水寺') }),
          t('入力すると「地図で見る」リンクが表示されます')),
        h('div.field', h('span.field-label', t('カテゴリ')),
          h('div.pl-cat-chips', { role: 'radiogroup', 'aria-label': t('カテゴリ') }, catChips), catInput),
        field(t('費用（円）'), h('input', { type: 'number', name: 'cost', value: it.cost ?? '', min: 0, step: 100, inputMode: 'numeric', placeholder: '0' })),
        field(t('メモ'), h('textarea', { name: 'memo', rows: 3, value: it.memo || '', placeholder: t('予約番号・持ち物・注意点など') })),
        orderCtl,
      );

      const save = async () => {
        const d = formData(form);
        const title = (d.title || '').trim();
        if (!title) { toast(t('タイトルを入力してください')); return false; }
        const date = dateCtl ? d.date : curDate;
        const cost = d.cost == null || isNaN(d.cost) ? null : Math.max(0, Math.round(d.cost));
        const obj = {
          ...it, tripId, title, date, time: d.time || '',
          place: (d.place || '').trim(), category: d.category, cost,
          memo: (d.memo || '').trim(), done: !!it.done,
        };
        if (!item || (it.date || '') !== date) obj.order = nextOrder(date);
        await db.put('plans', obj);
        upsertPlan(obj);
        rerenderPlans();
        toast(item ? t('保存しました') : t('予定を追加しました'));
      };

      const actions = [];
      if (item) actions.push({ label: t('削除'), danger: true, onClick: () => removeItem(item) });
      actions.push({ label: t('キャンセル') }, { label: item ? t('保存') : t('追加'), primary: true, onClick: save });

      const m = openModal({ title: item ? t('予定を編集') : t('予定を追加'), content: form, actions });
      // タイトル欄で Enter → 保存
      form.querySelector('input[name=title]').addEventListener('keydown', async (e) => {
        if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if ((await save()) !== false) m.close(); }
      });
    }

    // ---------- 予算 ----------
    function renderBudget() {
      const total = plans.reduce((s, p) => s + num(p.cost), 0);
      const doneCost = plans.filter((p) => p.done).reduce((s, p) => s + num(p.cost), 0);
      const budget = num(trip.budget);
      const actual = totalJPY(expenses, trip.currencies || []);
      const hasBudget = budget > 0;
      const over = hasBudget && total > budget;
      const pct = hasBudget ? Math.round((total / budget) * 100) : 0;

      const byCat = CATS.map((c) => ({ c, sum: plans.filter((p) => catOf(p.category) === c).reduce((s, p) => s + num(p.cost), 0) }))
        .filter((x) => x.sum > 0)
        .sort((a, b) => b.sum - a.sum);

      budgetEl.classList.toggle('over', over);
      budgetEl.replaceChildren(
        h('div.pl-card-head',
          h('h3', t('予算')),
          hasBudget ? h('button.icon-btn.pl-icon-btn', { onclick: editBudget, 'aria-label': t('予算を変更'), title: t('予算を変更') }, icon('edit', 16)) : null,
        ),
        h('div.pl-budget-figures',
          h('div', h('small.muted', t('予定の合計')), h('strong.pl-big', yen(total))),
          h('div.pl-right', h('small.muted', t('予算')), h('strong', hasBudget ? yen(budget) : t('未設定'))),
        ),
        // 実績（お金タブの支出合計）→ お金タブへ
        h('button.mn-plan-actual' + (hasBudget && actual > budget ? '.over' : ''), { onclick: () => ctx.navigate(`#/trip/${tripId}/money`) },
          icon('wallet', 16), t('実績（使ったお金）'), h('strong', yen(actual)), icon('forward', 14)),
        hasBudget ? h('div.pl-bar' + (over ? '.over' : ''), { role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.min(100, pct) },
          h('div.pl-bar-fill', { style: { width: Math.min(100, pct) + '%' } })) : null,
        hasBudget
          ? h('p.pl-budget-status' + (over ? '.over' : ''),
            over ? [icon('warning', 15), t('予算を {amount} オーバーしています（{pct}%）', { amount: yen(total - budget), pct })]
              : t('残り {amount}（{pct}% 使用予定）', { amount: yen(budget - total), pct }))
          : h('button.btn.small', { onclick: editBudget }, icon('plus', 14), t('予算を設定')),
        doneCost ? h('p.pl-done-cost.muted', t('完了済みの支出: {amount}', { amount: yen(doneCost) })) : null,
        byCat.length
          ? h('ul.pl-breakdown', byCat.map(({ c, sum }) => h(`li.pl-cat-${c.slug}`,
            h('div.pl-bd-row', h('span.pl-bd-name', catTile(c, '.sm'), t(c.key)), h('span.pl-bd-sum', yen(sum))),
            h('div.pl-bd-bar', h('div', { style: { width: (total ? (sum / total) * 100 : 0) + '%' } })),
          )))
          : h('p.muted.pl-note', t('予定に費用を入力すると、カテゴリ別の内訳が表示されます。')),
      );
    }

    function editBudget() {
      const form = h('div.form',
        field(t('予算（円）'), h('input', { type: 'number', name: 'budget', value: trip.budget ?? '', min: 0, step: 1000, inputMode: 'numeric', placeholder: t('例: 80000') }),
          t('空欄にすると予算なしになります')),
      );
      openModal({
        title: t('予算を設定'), content: form,
        actions: [
          { label: t('キャンセル') },
          {
            label: t('保存'), primary: true, onClick: async () => {
              const { budget } = formData(form);
              const value = budget == null || isNaN(budget) ? null : Math.max(0, Math.round(budget));
              const saved = await db.put('trips', { ...trip, budget: value });
              Object.assign(trip, saved);
              await ctx.refreshTrip?.();
              if (alive) renderBudget();
              toast(t('予算を保存しました'));
            },
          },
        ],
      });
    }

    // ---------- 持ち物 ----------
    function renderPacking() {
      packing.sort(sortPack);
      const checked = packing.filter((p) => p.checked).length;
      const total = packing.length;
      packCount.textContent = `${checked}/${total}`;
      packCount.classList.toggle('complete', total > 0 && checked === total);
      packBar.firstChild.style.width = (total ? (checked / total) * 100 : 0) + '%';
      packBar.classList.toggle('complete', total > 0 && checked === total);

      packList.replaceChildren(...(total
        ? packing.map((p) => h('li.pl-pack-item' + (p.checked ? '.checked' : ''),
          h('label',
            h('input', { type: 'checkbox', checked: !!p.checked, onchange: (e) => togglePack(p, e.target.checked) }),
            h('span', p.text)),
          h('button.icon-btn.pl-del', { onclick: () => removePack(p), 'aria-label': t('{name} を削除', { name: p.text }), title: t('削除') }, icon('close', 16)),
        ))
        : [h('li.pl-pack-empty',
          h('p.muted', t('持ち物リストはまだ空です。定番の持ち物をまとめて入れてから、いらないものを消すのがかんたん。')),
          h('button.btn.small', { onclick: addTemplate }, icon('plus', 14), t('定番の持ち物を追加')))]));

      packFoot.hidden = !total;
      packFoot.replaceChildren(
        total ? h('button.btn.small', { onclick: addTemplate }, icon('plus', 14), t('定番の持ち物を追加')) : null,
        checked ? h('button.btn.small.danger', { onclick: clearChecked }, icon('trash', 14), t('チェック済みを削除')) : null,
      );
    }

    const nextPackOrder = () => packing.reduce((m, p) => Math.max(m, (p.order ?? 0) + 1), 0);
    const norm = (s) => s.trim().toLowerCase();

    async function addPack() {
      const text = packInput.value.trim();
      if (!text) return;
      if (packing.some((p) => norm(p.text) === norm(text))) { toast(t('すでにリストにあります')); return; }
      packInput.value = '';
      const obj = await db.put('packing', { tripId, text, checked: false, order: nextPackOrder() });
      packing.push(obj);
      if (alive) renderPacking();
      packInput.focus();
    }

    async function togglePack(p, checked) {
      p.checked = checked;
      await db.put('packing', p);
      if (alive) renderPacking();
    }

    async function removePack(p) {
      await db.delete('packing', p.id);
      packing = packing.filter((x) => x.id !== p.id);
      if (alive) renderPacking();
    }

    async function addTemplate() {
      const have = new Set(packing.map((p) => norm(p.text)));
      const add = PACK_TEMPLATE.filter((x) => !have.has(norm(x)));
      if (!add.length) { toast(t('テンプレートの持ち物はすべて追加済みです')); return; }
      let order = nextPackOrder();
      for (const text of add) packing.push(await db.put('packing', { tripId, text, checked: false, order: order++ }));
      if (alive) renderPacking();
      toast(t('{n}件追加しました', { n: add.length }));
    }

    async function clearChecked() {
      const targets = packing.filter((p) => p.checked);
      if (!(await confirmDialog(t('チェック済みの {n} 件を削除しますか？', { n: targets.length })))) return;
      for (const p of targets) await db.delete('packing', p.id);
      packing = packing.filter((p) => !p.checked);
      if (alive) renderPacking();
    }

    // ---------- しおりを画像で送る ----------
    let sharing = false;
    async function shareShiori() {
      if (sharing) return;
      sharing = true;
      shareBtn.disabled = true;
      try {
        const blobs = await drawShiori({ trip, days, buckets: buckets(), packing });
        if (!alive) return;
        previewShare(openModal, {
          title: t('しおりを画像で送る'), blobs, fileBase: t('しおり-{name}', { name: safeName(trip.title) }),
          shareTitle: t('{title} のしおり', { title: trip.title || t('旅') }),
          hint: t('写真は使わず文字だけの画像です。位置情報は含まれません。'),
        });
      } catch {
        toast(t('画像を作れませんでした'));
      } finally { sharing = false; shareBtn.disabled = false; }
    }

    // ---------- 初回描画 ----------
    renderItinerary();
    renderBudget();
    renderPacking();

    return () => {
      alive = false;
      currentModal?.close();
    };
  },
};
