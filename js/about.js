// 「このアプリについて」: 使い方・データの保存・プライバシーポリシー・利用規約
import { h, icon, toast } from './ui.js';
import { APP_VERSION, canInstall, promptInstall, isStandalone, isPreviewBuild } from './pwa.js';
import { isNative } from './native.js';

// ▼ 公開前に必ず設定してください（空のままだと「未設定」と表示されます）
const OPERATOR = '';        // 運営者名（個人名・屋号など）
const CONTACT = '';         // 問い合わせ先（メールアドレスやフォームの URL）
const POLICY_DATE = '2026年12月2日'; // 制定日・改定日

const unset = (v) => v || '（公開前に設定してください）';

export default async function renderAbout(app) {
  const header = h('header.topbar',
    h('a.icon-btn', { href: '#/', 'aria-label': '旅の一覧へ' }, icon('back')),
    h('div.trip-title', h('h2', 'このアプリについて'), h('small.muted', `TravelMemory ${APP_VERSION}`)),
  );

  const storageBox = h('div.about-storage', h('p.muted', '保存容量を確認しています…'));
  const page = h('main.page.about',
    section('使い方', h('ol.about-steps',
      h('li', h('strong', '計画'), '：日程・持ち物を準備します。'),
      h('li', h('strong', 'お金'), '：支出を記録して、同行者と割り勘・精算します。'),
      h('li', h('strong', '記録'), '：旅行中に「いま」を写真付きで残します。'),
      h('li', h('strong', 'アルバム'), '：写真と動画を日ごとに整理します。'),
      h('li', h('strong', '作品'), '：写真から旅アルバムを自動で作ります。スライドショーや動画も作れます。'),
    )),
    section('ホーム画面に追加', installBlock()),
    section('データの保存について', h('div.form',
      h('p', 'TravelMemory のデータ（旅・記録・写真・動画）は、すべて', h('strong', 'お使いの端末のブラウザ内'), 'に保存されます。サーバーには送信されません。'),
      h('p', 'そのため、ブラウザのデータを消去したり、端末を変えたりするとデータは失われます。', h('strong', '旅が終わったら「バックアップ」'), 'でファイルに保存しておくことをおすすめします。'),
      storageBox,
    )),
    section('プライバシーポリシー', policy()),
    section('利用規約', terms()),
    h('p.muted.about-foot', `TravelMemory ${APP_VERSION} · 運営: ${unset(OPERATOR)}`),
  );
  app.append(header, page);
  renderStorage(storageBox);
}

function section(title, body) {
  return h('section.card.about-section', h('h3', title), body);
}

function installBlock() {
  if (isNative()) return h('p', 'アプリ版をお使いです。電波のない場所でも使えます。');
  if (isPreviewBuild()) return h('p', 'これはお試し用の表示です。ホーム画面への追加やバックアップの保存は、公開版のアプリで使えます。');
  if (isStandalone()) return h('p', 'ホーム画面から起動しています。オフラインでも使えます。');
  const box = h('div.form',
    h('p', 'ホーム画面に追加すると、アプリのように起動でき、電波のない場所でも使えます。'),
    h('ul.about-tips',
      h('li', h('strong', 'iPhone（Safari）'), '：共有ボタン → 「ホーム画面に追加」'),
      h('li', h('strong', 'Android（Chrome）'), '：メニュー → 「アプリをインストール」'),
      h('li', h('strong', 'パソコン（Chrome / Edge）'), '：アドレスバー右端のインストールボタン'),
    ),
  );
  if (canInstall()) {
    box.prepend(h('button.btn.primary', {
      style: { alignSelf: 'flex-start' },
      onclick: async () => { if (await promptInstall()) toast('インストールしました'); },
    }, icon('download', 16), 'インストール'));
  }
  return box;
}

async function renderStorage(box) {
  const rows = [];
  try {
    const est = await navigator.storage?.estimate?.();
    if (est) rows.push(h('p', `使用中: ${mb(est.usage)}（上限の目安: ${mb(est.quota)}）`));
    const persisted = await navigator.storage?.persisted?.();
    if (persisted) {
      rows.push(h('p.chip.accent', icon('check', 14), 'データは消えにくい設定になっています'));
    } else if (navigator.storage?.persist) {
      rows.push(h('p.muted', '容量が足りなくなると、ブラウザが古いデータを自動で消すことがあります。'));
      rows.push(h('button.btn.small', {
        style: { alignSelf: 'flex-start' },
        onclick: async () => {
          const ok = await navigator.storage.persist();
          toast(ok ? 'データを消えにくい設定にしました' : 'ブラウザに許可されませんでした。ホーム画面に追加すると許可されやすくなります', 4000);
          renderStorage(box);
        },
      }, 'データを消えにくくする'));
    }
  } catch { /* 非対応 */ }
  box.replaceChildren(...(rows.length ? rows : [h('p.muted', 'このブラウザでは保存容量を確認できません。')]));
}

const mb = (b) => (b == null ? '不明' : b > 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : `${(b / 1048576).toFixed(1)} MB`);

function policy() {
  return h('div.about-legal',
    h('p', `${unset(OPERATOR)}（以下「運営者」）は、TravelMemory（以下「本アプリ」）における利用者の情報の取り扱いを次のとおり定めます。`),
    h('h4', '1. 取得する情報'),
    h('p', '本アプリは、利用者が入力・追加した情報（旅の計画、記録、写真・動画など）を利用者の端末内にのみ保存します。運営者がこれらの情報を取得・閲覧することはありません。アカウント登録、アクセス解析、広告のための追跡も行いません。'),
    h('h4', '2. 写真・動画に含まれる情報'),
    h('p', '写真や動画には、撮影日時や撮影場所（位置情報）などの情報が含まれる場合があります。本アプリは撮影日時を整理のために読み取りますが、ファイルは元のまま端末内に保存されます。バックアップファイルや書き出した動画を他人に渡す際はご注意ください。'),
    h('h4', '3. 外部サービス'),
    h('p', '「地図で見る」を押すと Google マップが開きます。その際は Google のプライバシーポリシーが適用されます。'),
    h('h4', '4. データの削除'),
    h('p', '旅の設定画面から旅ごとに削除できます。ブラウザのサイトデータを消去すると、本アプリのすべてのデータが削除されます。'),
    h('h4', '5. お問い合わせ・改定'),
    h('p', `お問い合わせ: ${unset(CONTACT)}。本ポリシーを改定する場合は、本アプリ内でお知らせします。`),
    h('p.muted', `制定日: ${POLICY_DATE}`),
  );
}

function terms() {
  return h('div.about-legal',
    h('p', '本規約は、本アプリの利用条件を定めるものです。本アプリを利用した時点で、本規約に同意したものとみなします。'),
    h('h4', '1. 利用料金'),
    h('p', '本アプリは無料で利用できます。'),
    h('h4', '2. 利用者のコンテンツ'),
    h('p', '利用者が追加した写真・動画・文章などの権利は利用者に帰属します。他人の著作権・肖像権・プライバシーを侵害するコンテンツは利用しないでください。'),
    h('h4', '3. データの管理'),
    h('p', 'データは利用者の端末内に保存されます。端末の故障、ブラウザのデータ消去などによるデータの消失について、運営者は責任を負いません。定期的なバックアップをお願いします。'),
    h('h4', '4. 禁止事項'),
    h('p', '法令または公序良俗に反する行為、本アプリの運営を妨げる行為を禁止します。'),
    h('h4', '5. 免責・変更'),
    h('p', '本アプリは現状のまま提供され、特定の目的への適合性や不具合がないことを保証しません。運営者は、予告なく本アプリの内容や本規約を変更・終了することがあります。'),
    h('h4', '6. 準拠法'),
    h('p', '本規約は日本法に準拠します。'),
    h('p.muted', `制定日: ${POLICY_DATE}`),
  );
}
