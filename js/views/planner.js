// 旅行計画ビュー: 日程表 / 予算 / 持ち物リスト
import { db } from '../db.js';
import { h, icon, modal, field, formData, confirmDialog, toast, fmtDate, tripDays, ymd, yen } from '../ui.js';
import { totalJPY } from './money.js';

/** カテゴリ定義（slug は CSS 変数 --pl-cat-<slug> に対応） */
const CATS = [
  { key: '観光', slug: 'sight', emoji: '📸' },
  { key: '食事', slug: 'food', emoji: '🍽️' },
  { key: '移動', slug: 'move', emoji: '🚃' },
  { key: '宿泊', slug: 'stay', emoji: '🏨' },
  { key: '買い物', slug: 'shop', emoji: '🛍️' },
  { key: 'その他', slug: 'other', emoji: '📌' },
];
const catOf = (name) => CATS.find((c) => c.key === name) || CATS[CATS.length - 1];

const PACK_TEMPLATE = [
  'パスポート/身分証', '財布', '現金', 'クレジットカード', 'スマホ', 'スマホ充電器', 'モバイルバッテリー',
  '着替え', '下着・靴下', 'パジャマ', '洗面用具', 'タオル', '常備薬', '保険証', '眼鏡・コンタクト',
  '折りたたみ傘', 'エコバッグ', 'チケット・予約確認書',
];

const NO_TIME = '￿';
const sortItems = (a, b) =>
  (a.time || NO_TIME).localeCompare(b.time || NO_TIME) || (a.order ?? 0) - (b.order ?? 0);
const sortPack = (a, b) => (a.order ?? 0) - (b.order ?? 0);
const mapURL = (place) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(place);
const num = (v) => (v == null || v === '' || isNaN(Number(v)) ? 0 : Number(v));

export default {
  id: 'plan',
  title: '計画',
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
      type: 'text', placeholder: '持ち物を追加（Enter）', maxLength: 60, 'aria-label': '持ち物を追加',
      onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addPack(); } },
    });
    const packFoot = h('div.pl-pack-foot');

    root.append(h('div.pl-layout',
      h('div.pl-main',
        h('div.section-head',
          h('div.pl-head-title', h('h2', '日程表'), itinSummary),
          h('button.btn.primary', { onclick: () => editItem(null, defaultDate()) }, icon('plus'), '予定を追加'),
        ),
        itinEl,
      ),
      h('aside.pl-side',
        budgetEl,
        h('section.card.pl-card.pl-packing',
          h('div.pl-card-head', h('h3', '持ち物リスト'), packCount),
          packBar,
          h('div.pl-pack-add', packInput,
            h('button.btn.primary.pl-add-btn', { onclick: () => addPack(), 'aria-label': '追加' }, icon('plus'))),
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
      const list = days.map((d, i) => ({ date: d, label: `${i + 1}日目`, sub: fmtDate(d), items: [] }));
      const undated = { date: '', label: '日付未定', sub: days.length ? '期間外・日付未定の予定' : '', items: [], undated: true };
      for (const p of plans) (list.find((b) => b.date === p.date) || undated).items.push(p);
      if (!days.length || undated.items.length) list.push(undated);
      for (const b of list) b.items.sort(sortItems);
      return list;
    }

    function renderItinerary() {
      const done = plans.filter((p) => p.done).length;
      itinSummary.textContent = plans.length ? `${plans.length}件・完了 ${done}` : '';
      itinEl.replaceChildren(...buckets().map(renderDay));
    }

    function renderDay(b) {
      const subtotal = b.items.reduce((s, p) => s + num(p.cost), 0);
      const isToday = b.date && b.date === today;
      return h('section.pl-day' + (isToday ? '.today' : '') + (b.undated ? '.undated' : ''),
        h('header.pl-day-head',
          h('div.pl-day-title',
            h('strong', b.label),
            b.sub ? h('span.muted', b.sub) : null,
            isToday ? h('span.chip.accent', '今日') : null,
          ),
          h('div.pl-day-tools',
            subtotal ? h('span.pl-day-cost', yen(subtotal)) : null,
            h('button.icon-btn', { onclick: () => editItem(null, b.date), 'aria-label': `${b.label}に予定を追加`, title: '予定を追加' }, icon('plus')),
          ),
        ),
        b.items.length
          ? h('ul.pl-items', b.items.map((p, i) => renderItem(p, i, b.items)))
          : h('button.pl-day-empty', { onclick: () => editItem(null, b.date) }, icon('plus', 16), '予定を追加'),
      );
    }

    function renderItem(p, idx, siblings) {
      const c = catOf(p.category);
      return h(`li.pl-item.cat-${c.slug}` + (p.done ? '.done' : ''),
        h('label.pl-check', { title: '完了' },
          h('input', {
            type: 'checkbox', checked: !!p.done, 'aria-label': `${p.title} を完了にする`,
            onchange: (e) => toggleDone(p, e.target.checked),
          })),
        h('div.pl-time', p.time || '--:--'),
        h('div.pl-body', { onclick: (e) => { if (!e.target.closest('a')) editItem(p); } },
          h('div.pl-title-row',
            h('span.pl-cat', c.emoji + ' ' + c.key),
            h('strong.pl-title', p.title),
          ),
          (p.place || p.cost != null && p.cost !== '') ? h('div.pl-meta',
            p.place ? h('span.pl-place', icon('map', 14), h('span', p.place)) : null,
            p.place ? h('a.pl-maplink', { href: mapURL(p.place), target: '_blank', rel: 'noopener noreferrer' }, '地図で見る') : null,
            p.cost != null && p.cost !== '' ? h('span.pl-cost', yen(p.cost)) : null,
          ) : null,
          p.memo ? h('p.pl-memo', p.memo) : null,
        ),
        h('div.pl-actions',
          h('button.icon-btn', { onclick: () => move(siblings, idx, -1), disabled: idx === 0, 'aria-label': '上へ', title: '上へ' }, icon('up', 16)),
          h('button.icon-btn', { onclick: () => move(siblings, idx, 1), disabled: idx === siblings.length - 1, 'aria-label': '下へ', title: '下へ' }, icon('down', 16)),
          h('button.icon-btn', { onclick: () => editItem(p), 'aria-label': '編集', title: '編集' }, icon('edit', 16)),
          h('button.icon-btn.pl-del', { onclick: () => removeItem(p), 'aria-label': '削除', title: '削除' }, icon('trash', 16)),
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

    async function move(siblings, idx, dir) {
      const j = idx + dir;
      if (j < 0 || j >= siblings.length) return;
      siblings.forEach((it, i) => { it.order = i; });
      const a = siblings[idx], b = siblings[j];
      [a.order, b.order] = [b.order, a.order];
      // 時刻順で並ぶため、時刻が異なる場合は時刻も入れ替えて位置を交換する
      const timeSwapped = (a.time || '') !== (b.time || '');
      if (timeSwapped) [a.time, b.time] = [b.time || '', a.time || ''];
      await Promise.all(siblings.map((it) => db.put('plans', it)));
      rerenderPlans();
      if (timeSwapped) toast('時刻も入れ替えました');
    }

    async function removeItem(p) {
      if (!(await confirmDialog(`「${p.title}」を削除しますか？`))) return false;
      await db.delete('plans', p.id);
      plans = plans.filter((x) => x.id !== p.id);
      rerenderPlans();
      toast('削除しました');
      return true;
    }

    function editItem(item, presetDate = '') {
      const it = item || {};
      const catSel = h('select', { name: 'category' }, CATS.map((c) => h('option', { value: c.key }, `${c.emoji} ${c.key}`)));
      catSel.value = catOf(it.category || '観光').key;

      let dateCtl = null;
      const curDate = item ? (it.date || '') : (presetDate || '');
      if (days.length) {
        const opts = days.map((d, i) => [d, `${i + 1}日目 ${fmtDate(d)}`]);
        if (curDate && !days.includes(curDate)) opts.push([curDate, `${fmtDate(curDate)}（期間外）`]);
        opts.push(['', '日付未定']);
        dateCtl = h('select', { name: 'date' }, opts.map(([v, l]) => h('option', { value: v }, l)));
        dateCtl.value = curDate;
      }

      const form = h('div.form.pl-form',
        field('タイトル', h('input', { type: 'text', name: 'title', value: it.title || '', placeholder: '例: 清水寺を参拝', maxLength: 100 })),
        h('div.row',
          dateCtl ? field('日付', dateCtl) : null,
          field('時刻', h('input', { type: 'time', name: 'time', value: it.time || '' })),
        ),
        field('場所', h('input', { type: 'text', name: 'place', value: it.place || '', placeholder: '例: 清水寺' }),
          '入力すると「地図で見る」リンクが表示されます'),
        h('div.row',
          field('カテゴリ', catSel),
          field('費用（円）', h('input', { type: 'number', name: 'cost', value: it.cost ?? '', min: 0, step: 100, inputMode: 'numeric', placeholder: '0' })),
        ),
        field('メモ', h('textarea', { name: 'memo', rows: 3, value: it.memo || '', placeholder: '予約番号・持ち物・注意点など' })),
      );

      const save = async () => {
        const d = formData(form);
        const title = (d.title || '').trim();
        if (!title) { toast('タイトルを入力してください'); return false; }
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
        toast(item ? '保存しました' : '予定を追加しました');
      };

      const actions = [];
      if (item) actions.push({ label: '削除', danger: true, onClick: () => removeItem(item) });
      actions.push({ label: 'キャンセル' }, { label: item ? '保存' : '追加', primary: true, onClick: save });

      const m = openModal({ title: item ? '予定を編集' : '予定を追加', content: form, actions });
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
          h('h3', '予算'),
          h('button.icon-btn', { onclick: editBudget, 'aria-label': '予算を設定', title: '予算を設定' }, icon('edit', 16)),
        ),
        h('div.pl-budget-figures',
          h('div', h('small.muted', '予定の合計'), h('strong.pl-big', yen(total))),
          h('div.pl-right', h('small.muted', '予算'), h('strong', hasBudget ? yen(budget) : '未設定')),
        ),
        // 実績（お金タブの支出合計）→ お金タブへ
        h('button.mn-plan-actual' + (hasBudget && actual > budget ? '.over' : ''), { onclick: () => ctx.navigate(`#/trip/${tripId}/money`) },
          icon('wallet', 16), '実績（使ったお金）', h('strong', yen(actual)), icon('forward', 14)),
        hasBudget ? h('div.pl-bar' + (over ? '.over' : ''), { role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.min(100, pct) },
          h('div.pl-bar-fill', { style: { width: Math.min(100, pct) + '%' } })) : null,
        hasBudget
          ? h('p.pl-budget-status' + (over ? '.over' : ''),
            over ? `⚠ 予算を ${yen(total - budget)} オーバーしています（${pct}%）` : `残り ${yen(budget - total)}（${pct}% 使用予定）`)
          : h('button.btn.small', { onclick: editBudget }, icon('plus', 14), '予算を設定'),
        doneCost ? h('p.pl-done-cost.muted', `完了済みの支出: ${yen(doneCost)}`) : null,
        byCat.length
          ? h('ul.pl-breakdown', byCat.map(({ c, sum }) => h(`li.cat-${c.slug}`,
            h('div.pl-bd-row', h('span', `${c.emoji} ${c.key}`), h('span.pl-bd-sum', yen(sum))),
            h('div.pl-bd-bar', h('div', { style: { width: (total ? (sum / total) * 100 : 0) + '%' } })),
          )))
          : h('p.muted.pl-note', '予定に費用を入力すると、カテゴリ別の内訳が表示されます。'),
      );
    }

    function editBudget() {
      const form = h('div.form',
        field('予算（円）', h('input', { type: 'number', name: 'budget', value: trip.budget ?? '', min: 0, step: 1000, inputMode: 'numeric', placeholder: '例: 80000' }),
          '空欄にすると予算なしになります'),
      );
      openModal({
        title: '予算を設定', content: form,
        actions: [
          { label: 'キャンセル' },
          {
            label: '保存', primary: true, onClick: async () => {
              const { budget } = formData(form);
              const value = budget == null || isNaN(budget) ? null : Math.max(0, Math.round(budget));
              const saved = await db.put('trips', { ...trip, budget: value });
              Object.assign(trip, saved);
              await ctx.refreshTrip?.();
              if (alive) renderBudget();
              toast('予算を保存しました');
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
          h('button.icon-btn.pl-del', { onclick: () => removePack(p), 'aria-label': `${p.text} を削除`, title: '削除' }, icon('close', 14)),
        ))
        : [h('li.pl-pack-empty.muted', 'まだ持ち物がありません。テンプレートから追加できます。')]));

      packFoot.replaceChildren(
        h('button.btn.small', { onclick: addTemplate }, icon('plus', 14), 'テンプレート追加'),
        checked ? h('button.btn.small.danger', { onclick: clearChecked }, 'チェック済みを削除') : null,
      );
    }

    const nextPackOrder = () => packing.reduce((m, p) => Math.max(m, (p.order ?? 0) + 1), 0);
    const norm = (s) => s.trim().toLowerCase();

    async function addPack() {
      const text = packInput.value.trim();
      if (!text) return;
      if (packing.some((p) => norm(p.text) === norm(text))) { toast('すでにリストにあります'); return; }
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
      const add = PACK_TEMPLATE.filter((t) => !have.has(norm(t)));
      if (!add.length) { toast('テンプレートの持ち物はすべて追加済みです'); return; }
      let order = nextPackOrder();
      for (const text of add) packing.push(await db.put('packing', { tripId, text, checked: false, order: order++ }));
      if (alive) renderPacking();
      toast(`${add.length}件追加しました`);
    }

    async function clearChecked() {
      const targets = packing.filter((p) => p.checked);
      if (!(await confirmDialog(`チェック済みの ${targets.length} 件を削除しますか？`))) return;
      for (const p of targets) await db.delete('packing', p.id);
      packing = packing.filter((p) => !p.checked);
      if (alive) renderPacking();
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
