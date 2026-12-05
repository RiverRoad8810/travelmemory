// ホームの「撮る」（旅行中だけ）: 旅の中に入らずに、いまの写真をその旅の記録に 1 枚 = 1 記録で残す
//   旅行中の旅が 2 つ以上あるときは、撮ったあとにどの旅に入れるか選ぶ。旅行中でなければ何も出さない
//   クラスは記録の画面と同じ jn- 接頭辞（css/journal.css）
import { db, addMediaFiles } from '../../db.js';
import { h, icon, modal, toast } from '../../ui.js';
import { t } from '../../i18n.js';
import { quickEntries } from './quick.js';

/** 旅行中の旅を選ぶ（閉じたら null） */
function chooseTrip(trips) {
  return new Promise((resolve) => {
    let picked = null;
    const m = modal({
      title: t('どの旅に入れますか？'),
      content: h('div.jn-hs-choices', trips.map((tr) => h('button.btn', {
        type: 'button', onclick: () => { picked = tr; m.close(); },
      }, tr.title))),
      onClose: () => resolve(picked),
    });
  });
}

/**
 * @param {object[]} ongoing 今日が期間中の旅
 * @returns {HTMLElement|null}
 */
export function homeShotCard(ongoing) {
  if (!ongoing?.length) return null;
  const one = ongoing.length === 1 ? ongoing[0] : null;

  const status = h('p.jn-hs-status', { 'aria-live': 'polite' });
  const input = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: () => save([...input.files]) });
  const btn = h('button.btn.primary.jn-hs-shoot', { type: 'button', onclick: () => input.click() }, icon('camera', 20), h('span', t('撮る')));

  let saving = false;
  async function save(files) {
    input.value = ''; // 同じファイルを選び直しても反応するように
    files = files.filter((f) => f.type.startsWith('image/'));
    if (!files.length || saving) return;
    const trip = one || await chooseTrip(ongoing);
    if (!trip) return; // 選ばずに閉じた（保存しない）
    saving = true; btn.disabled = true; btn.lastChild.textContent = t('保存中…');
    try {
      const added = await addMediaFiles(trip.id, files);
      if (!added.length) return; // 容量不足など（理由は addMediaFiles が知らせる）
      for (const e of quickEntries(trip.id, added)) await db.put('entries', e);
      toast(t('「{title}」に記録しました', { title: trip.title }));
      status.replaceChildren(icon('check', 14), h('span', t('記録しました')),
        h('a', { href: `#/trip/${trip.id}/journal` }, t('記録を見る'), icon('forward', 12)));
    } catch (e) {
      console.error(e); toast(t('保存に失敗しました: {msg}', { msg: e.message }));
    } finally {
      saving = false; btn.disabled = false; btn.lastChild.textContent = t('撮る');
    }
  }

  return h('section.card.jn-hs', { 'aria-label': t('いまを撮る') },
    btn,
    h('small.jn-hs-tip.muted', one ? t('撮った写真は「{title}」の記録に入ります。コメントは後から書けます。', { title: one.title })
      : t('撮ったあとに、どの旅の記録に入れるか選べます。')),
    status,
    input,
  );
}
