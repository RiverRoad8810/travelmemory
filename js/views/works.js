// 作品タブ: 旅アルバム・スライドショー・ムービーの入口（作り方を選ぶ）と、作った作品の一覧
// ルート: #/trip/:id/works
//   旅アルバム（主役）→ book（いちばん新しいアルバム、無ければ作成）/ スライドショー → slideshow/new / 自分で編集 → vlog/new
//   おまかせムービー（vlog/auto）は入口から外したが、ルートは残っている
//   作品をタップ: アルバムは book/:id（ビューア）、スライドショーはその場で全画面再生、ムービーは vlog/:id（エディタ）
import { db, mediaURL, onChange } from '../db.js';
import { h, icon, modal, toast, confirmDialog, empty, fmtDate } from '../ui.js';
import { playShow } from './slideshow.js';
import { t } from '../i18n.js';

// 種類のチップ: 主役の旅アルバムだけゴールド、ほかはモノトーン（アイコンと名前で見分ける）
const KIND = {
  book: { label: t('旅アルバム'), chip: '.accent', icon: 'album' },
  show: { label: t('スライドショー'), chip: '', icon: 'slideshow' },
  vlog: { label: t('ムービー'), chip: '', icon: 'movie' },
};
/** 2025.04.12 – 04.18（表紙の見本用。言語によらない数字の並び） */
function dotRange(a, b) {
  const p = (s) => /^(\d{4})-(\d{2})-(\d{2})/.exec(s || '');
  const x = p(a), y = p(b);
  if (!x) return '';
  const full = `${x[1]}.${x[2]}.${x[3]}`;
  if (!y || b === a) return full;
  return `${full} – ${y[1] !== x[1] ? `${y[1]}.` : ''}${y[2]}.${y[3]}`;
}

export default {
  id: 'works',
  title: t('作品'),
  icon: 'works',

  async render(root, ctx) {
    const { trip, tripId } = ctx;
    const base = `#/trip/${tripId}`;
    let disposed = false;
    let player = null;
    let media = [];
    let works = [];

    // 読み込み中のプレースホルダー
    root.replaceChildren(h('div.wk-loading', { 'aria-hidden': 'true' },
      h('div.skeleton.wk-sk-hero'), h('div.wk-sk-row', h('div.skeleton'), h('div.skeleton')),
      h('div.skeleton.wk-sk-item'), h('div.skeleton.wk-sk-item')));

    async function load() {
      const [m, shows, vlogs, books] = await Promise.all([db.byTrip('media', tripId), db.byTrip('shows', tripId), db.byTrip('vlogs', tripId), db.byTrip('books', tripId)]);
      media = m;
      const map = new Map(m.map((x) => [x.id, x]));
      works = [
        ...books.map((b) => ({
          kind: 'book', id: b.id, raw: b, title: b.title || t('旅アルバム'),
          date: b.updatedAt || b.createdAt || '',
          countText: t('{n}ページ', { n: (b.pages || []).length }),
          cover: [b.pages?.find((p) => p.type === 'cover'), ...(b.pages || [])].flatMap((p) => p?.mediaIds || []).map((id) => map.get(id)).find(Boolean),
        })),
        ...shows.map((s) => ({
          kind: 'show', id: s.id, raw: s, title: s.title || t('無題のスライドショー'),
          date: s.updatedAt || s.createdAt || '',
          countText: t('{n}枚', { n: (s.mediaIds || []).filter((id) => map.has(id)).length }),
          cover: (s.mediaIds || []).map((id) => map.get(id)).find(Boolean),
        })),
        ...vlogs.map((v) => ({
          kind: 'vlog', id: v.id, raw: v, title: v.title || t('無題のムービー'), auto: !!v.auto,
          date: v.updatedAt || v.createdAt || '',
          countText: t('{n}クリップ', { n: (v.clips || []).length }),
          cover: (v.clips || []).map((c) => c.mediaId && map.get(c.mediaId)).find(Boolean),
        })),
      ].sort((a, b) => b.date.localeCompare(a.date));
    }

    // ---- 操作 ----
    function play(w) {
      player?.destroy();
      player = playShow({ trip, show: w.raw, media, onClose: () => { player = null; } });
    }
    function open(w) {
      if (w.kind === 'show') play(w);
      else if (w.kind === 'book') ctx.navigate(`${base}/book/${w.id}`);
      else ctx.navigate(`${base}/vlog/${w.id}`);
    }
    async function remove(w) {
      const what = KIND[w.kind].label;
      if (!(await confirmDialog(t('{kind}「{title}」を削除しますか？（写真・動画は残ります）', { kind: what, title: w.title })))) return;
      try {
        await db.delete({ show: 'shows', vlog: 'vlogs', book: 'books' }[w.kind], w.id);
        toast(t('削除しました'));
      } catch (e) {
        console.error(e); toast(t('削除できませんでした'));
      }
      await refresh();
    }
    function menu(w) {
      const item = (ic, label, sub, fn, cls = '') => h('button.menu-item' + cls, { type: 'button', onclick: () => { m.close(); fn(); } },
        icon(ic, 20), h('span', label, sub ? h('small.muted', sub) : null));
      const items = w.kind === 'show'
        ? [
          item('play', t('再生'), t('全画面で上映します'), () => play(w)),
          item('edit', t('編集'), t('写真・順番・BGM を変更'), () => ctx.navigate(`${base}/slideshow/${w.id}`)),
        ]
        : w.kind === 'book'
          ? [item('album', t('開く'), t('めくる・編集・画像や PDF で保存'), () => open(w))]
          : [item('edit', t('開いて編集'), t('再生・編集・書き出し'), () => ctx.navigate(`${base}/vlog/${w.id}`))];
      items.push(item('trash', t('削除'), null, () => remove(w), '.wk-menu-danger'));
      const m = modal({ title: w.title, content: h('div.menu-list', items) });
    }

    // ---- 描画 ----
    function choice(href, ic, title, text) {
      return h('a.wk-choice', { href },
        h('span.wk-choice-icon', icon(ic, 22)),
        h('span.wk-choice-text',
          h('strong', title),
          h('span.wk-choice-desc', text)),
        h('span.wk-choice-go', icon('forward', 18)),
      );
    }

    /** 主役: 旅アルバム。表紙の写真を本の形で大きく見せ、ゴールドの主ボタン */
    function hero() {
      const latest = works.find((w) => w.kind === 'book');
      const images = media.filter((m) => m.type === 'image');
      const cover = latest?.cover || media.find((m) => m.id === trip.coverMediaId)
        || images.find((m) => m.favorite) || images[0] || media[0];
      const href = `${base}/book`;
      const dest = trip.destination || trip.title || '';
      const range = dotRange(trip.startDate, trip.endDate);
      return h('div.wk-hero',
        h('a.wk-hero-book', { href, tabindex: '-1', 'aria-hidden': 'true' },
          cover ? h('img', { src: mediaURL(cover, cover.type === 'image' ? 'full' : 'thumb'), alt: '', loading: 'lazy', decoding: 'async' }) : h('span.wk-hero-ph', icon('album', 36)),
          h('span.wk-hero-cover-text',
            h('span.wk-hero-kicker', 'Travel Memory'),
            h('span.wk-hero-cover-foot',
              dest ? h('strong.wk-hero-dest', dest) : null,
              range ? h('small.wk-hero-range', range) : null))),
        h('div.wk-hero-body',
          h('span.eyebrow', 'PHOTO BOOK'),
          h('h3.wk-hero-title', t('旅アルバム')),
          h('p.wk-hero-desc', t('写真から、おしゃれなアルバムを自動で作ります')),
          h('a.btn.primary.wk-hero-btn', { href }, icon('album', 18), latest ? t('アルバムを開く') : t('アルバムをつくる'), icon('forward', 16)),
          h('small.wk-hero-note.muted', t('画像や PDF で保存して、送ったり印刷したりできます'))),
      );
    }

    function row(w) {
      const k = KIND[w.kind];
      const date = w.date ? fmtDate(w.date) : '';
      return h('li.wk-item',
        h('button.wk-item-main', { type: 'button', onclick: () => open(w), 'aria-label': w.kind === 'show' ? t('{kind}「{title}」を再生', { kind: k.label, title: w.title }) : t('{kind}「{title}」を開く', { kind: k.label, title: w.title }) },
          h('span.wk-thumb' + (w.kind === 'book' ? '.wk-thumb-book' : ''),
            w.cover ? h('img', { src: mediaURL(w.cover, 'thumb'), alt: '', loading: 'lazy' }) : icon(k.icon, 22),
            h('span.wk-thumb-badge', icon(w.kind === 'show' ? 'play' : w.kind === 'book' ? 'album' : 'edit', 12))),
          h('span.wk-item-text',
            h('span.wk-item-kind',
              h('span.chip' + k.chip, icon(k.icon, 12), k.label),
              w.auto ? h('span.chip', icon('sparkle', 12), t('おまかせ')) : null),
            h('strong.wk-item-title', w.title),
            h('small.muted', [date, w.countText].filter(Boolean).join(' · '))),
        ),
        h('button.icon-btn.wk-more', { type: 'button', onclick: () => menu(w), 'aria-label': t('「{title}」のメニュー', { title: w.title }), title: t('メニュー') }, icon('more', 22)),
      );
    }

    function draw() {
      if (!media.length) {
        root.replaceChildren(empty('album', t('写真がまだありません'), t('旅の写真を追加すると、アルバムやスライドショーを作れます。'),
          h('a.btn.primary', { href: `${base}/album` }, icon('album'), t('アルバムに写真を追加しよう'))));
        return;
      }
      const nImg = media.filter((m) => m.type === 'image').length;
      const nVid = media.length - nImg;
      root.replaceChildren(
        h('section.wk-make',
          h('div.wk-head',
            h('h2', t('つくる')),
            h('small.muted', nVid ? t('写真{a}枚・動画{b}本から', { a: nImg, b: nVid }) : t('写真{n}枚から', { n: nImg }))),
          hero(),
          h('div.wk-choices',
            choice(`${base}/slideshow/new`, 'slideshow', t('スライドショー'), t('写真を選んで、切り替え効果と BGM で上映')),
            choice(`${base}/vlog/new`, 'vlog', t('自分で編集（動画）'), t('写真と動画を並べて、字幕や BGM を付ける')),
          ),
        ),
        h('section.wk-list',
          h('div.wk-head', h('h2', t('作った作品')), works.length ? h('small.muted', t('{n}件', { n: works.length })) : null),
          works.length
            ? h('ul.wk-items', works.map(row))
            : h('p.wk-none.muted', t('まだ作品はありません。上のカードから作ってみましょう。')),
        ),
      );
    }

    // 読み込み中に変更が来たら、終わってからもう一度読む
    let pending = null, again = false;
    function refresh() {
      if (pending) { again = true; return pending; }
      pending = (async () => {
        try {
          do { again = false; await load(); } while (again && !disposed);
          if (!disposed) draw();
        } finally { pending = null; }
      })();
      return pending;
    }

    await refresh();

    const off = onChange((store) => {
      if (disposed || !['media', 'shows', 'vlogs', 'books'].includes(store)) return;
      refresh();
    });

    return () => {
      disposed = true;
      off();
      player?.destroy();
      player = null;
    };
  },
};
