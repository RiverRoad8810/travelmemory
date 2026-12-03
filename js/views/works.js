// 作品タブ: 旅アルバム・スライドショー・ムービーの入口（作り方を選ぶ）と、作った作品の一覧
// ルート: #/trip/:id/works
//   旅アルバム（主役）→ book（いちばん新しいアルバム、無ければ作成）/ スライドショー → slideshow/new / 自分で編集 → vlog/new
//   おまかせムービー（vlog/auto）は入口から外したが、ルートは残っている
//   作品をタップ: アルバムは book/:id（ビューア）、スライドショーはその場で全画面再生、ムービーは vlog/:id（エディタ）
import { db, mediaURL, onChange } from '../db.js';
import { h, icon, modal, toast, confirmDialog, empty, fmtDate } from '../ui.js';
import { playShow } from './slideshow.js';

const KIND = {
  book: { label: '旅アルバム', chip: 'sun', icon: 'album' },
  show: { label: 'スライドショー', chip: 'sky', icon: 'slideshow' },
  vlog: { label: 'ムービー', chip: 'accent', icon: 'movie' },
};

export default {
  id: 'works',
  title: '作品',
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
          kind: 'book', id: b.id, raw: b, title: b.title || '旅アルバム',
          date: b.updatedAt || b.createdAt || '',
          count: (b.pages || []).length, countUnit: 'ページ',
          cover: [b.pages?.find((p) => p.type === 'cover'), ...(b.pages || [])].flatMap((p) => p?.mediaIds || []).map((id) => map.get(id)).find(Boolean),
        })),
        ...shows.map((s) => ({
          kind: 'show', id: s.id, raw: s, title: s.title || '無題のスライドショー',
          date: s.updatedAt || s.createdAt || '',
          count: (s.mediaIds || []).filter((id) => map.has(id)).length, countUnit: '枚',
          cover: (s.mediaIds || []).map((id) => map.get(id)).find(Boolean),
        })),
        ...vlogs.map((v) => ({
          kind: 'vlog', id: v.id, raw: v, title: v.title || '無題のムービー', auto: !!v.auto,
          date: v.updatedAt || v.createdAt || '',
          count: (v.clips || []).length, countUnit: 'クリップ',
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
      if (!(await confirmDialog(`${what}「${w.title}」を削除しますか？（写真・動画は残ります）`))) return;
      try {
        await db.delete({ show: 'shows', vlog: 'vlogs', book: 'books' }[w.kind], w.id);
        toast('削除しました');
      } catch (e) {
        console.error(e); toast('削除できませんでした');
      }
      await refresh();
    }
    function menu(w) {
      const item = (ic, label, sub, fn, cls = '') => h('button.menu-item' + cls, { type: 'button', onclick: () => { m.close(); fn(); } },
        icon(ic, 20), h('span', label, sub ? h('small.muted', sub) : null));
      const items = w.kind === 'show'
        ? [
          item('play', '再生', '全画面で上映します', () => play(w)),
          item('edit', '編集', '写真・順番・BGM を変更', () => ctx.navigate(`${base}/slideshow/${w.id}`)),
        ]
        : w.kind === 'book'
          ? [item('album', '開く', 'めくる・編集・画像や PDF で保存', () => open(w))]
          : [item('edit', '開いて編集', '再生・編集・書き出し', () => ctx.navigate(`${base}/vlog/${w.id}`))];
      items.push(item('trash', '削除', null, () => remove(w), '.wk-menu-danger'));
      const m = modal({ title: w.title, content: h('div.menu-list', items) });
    }

    // ---- 描画 ----
    function choice(href, ic, title, text, primary) {
      return h('a.wk-choice' + (primary ? '.wk-primary' : ''), { href },
        h('span.wk-choice-icon', icon(ic, primary ? 28 : 22)),
        h('span.wk-choice-text',
          primary ? h('span.wk-badge', 'おすすめ') : null,
          h('strong', title),
          h('span.wk-choice-desc', text)),
        h('span.wk-choice-go', icon('forward', 18)),
      );
    }

    function row(w) {
      const k = KIND[w.kind];
      const date = w.date ? fmtDate(w.date) : '';
      return h('li.wk-item',
        h('button.wk-item-main', { type: 'button', onclick: () => open(w), 'aria-label': `${k.label}「${w.title}」を${w.kind === 'show' ? '再生' : '開く'}` },
          h('span.wk-thumb' + (w.kind === 'book' ? '.wk-thumb-book' : ''),
            w.cover ? h('img', { src: mediaURL(w.cover, 'thumb'), alt: '', loading: 'lazy' }) : icon(k.icon, 22),
            h('span.wk-thumb-badge', icon(w.kind === 'show' ? 'play' : w.kind === 'book' ? 'album' : 'edit', 12))),
          h('span.wk-item-text',
            h('span.wk-item-kind',
              h('span.chip.' + k.chip, icon(k.icon, 12), k.label),
              w.auto ? h('span.chip.sun', icon('sparkle', 12), 'おまかせ') : null),
            h('strong.wk-item-title', w.title),
            h('small.muted', [date, `${w.count}${w.countUnit}`].filter(Boolean).join(' · '))),
        ),
        h('button.icon-btn.wk-more', { type: 'button', onclick: () => menu(w), 'aria-label': `「${w.title}」のメニュー`, title: 'メニュー' }, icon('more', 22)),
      );
    }

    function draw() {
      if (!media.length) {
        root.replaceChildren(empty('album', '写真がまだありません', '旅の写真を追加すると、アルバムやスライドショーを作れます。',
          h('a.btn.primary', { href: `${base}/album` }, icon('album'), 'アルバムに写真を追加しよう')));
        return;
      }
      const nImg = media.filter((m) => m.type === 'image').length;
      const nVid = media.length - nImg;
      root.replaceChildren(
        h('section.wk-make',
          h('div.wk-head',
            h('h2', 'つくる'),
            h('small.muted', [`写真${nImg}枚`, nVid ? `動画${nVid}本` : null].filter(Boolean).join('・') + 'から')),
          h('div.wk-choices',
            choice(`${base}/book`, 'album', '旅アルバム', '写真から、おしゃれなアルバムを自動で作ります', true),
            choice(`${base}/slideshow/new`, 'slideshow', 'スライドショー', '写真を選んで、切り替え効果と BGM で上映'),
            choice(`${base}/vlog/new`, 'vlog', '自分で編集（動画）', '写真と動画を並べて、字幕や BGM を付ける'),
          ),
        ),
        h('section.wk-list',
          h('div.wk-head', h('h2', '作った作品'), works.length ? h('small.muted', `${works.length}件`) : null),
          works.length
            ? h('ul.wk-items', works.map(row))
            : h('p.wk-none.muted', 'まだ作品はありません。上のカードから作ってみましょう。'),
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
