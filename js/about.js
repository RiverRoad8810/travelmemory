// 「このアプリについて」: 使い方・データの保存・プライバシーポリシー・利用規約
import { h, icon, toast } from './ui.js';
import { APP_VERSION, canInstall, promptInstall, isStandalone, isPreviewBuild } from './pwa.js';
import { isNative } from './native.js';
import { t, lang, locale } from './i18n.js';

// ▼ 公開前に必ず設定してください（空のままだと「未設定」と表示されます）
const OPERATOR = 'RiverRoad';      // 運営者名（個人名・屋号など）
const CONTACT = 'travelmemory.support@gmail.com';      // 問い合わせ先（メールアドレスやフォームの URL）
const POLICY_DATE = '2026-12-06'; // 制定日（表示は言語に合わせて整形）
const POLICY_REVISED = '2026-12-14'; // プライバシーポリシーの改定日（KKday への広告リンクを追記）

const unset = (v) => v || t('（公開前に設定してください）');
const policyDate = (d = POLICY_DATE) => new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(d + 'T00:00:00'));
/** 「**太字**」を含む訳文を strong 付きのノード列にする（文を断片に分けずに訳すため） */
const rich = (s) => String(s).split('**').map((part, i) => (i % 2 ? h('strong', part) : part));
/** 日本語以外では、規約・ポリシーの冒頭に「日本語版が優先」の注記を入れる */
const transNote = () => (lang === 'ja' ? null : h('p.hint', t('この翻訳は参考です。内容に違いがある場合は日本語版が優先されます。')));

export default async function renderAbout(app) {
  const header = h('header.topbar',
    h('a.icon-btn', { href: '#/settings', 'aria-label': t('戻る') }, icon('back')),
    h('div.trip-title', h('h2', t('このアプリについて')), h('small.muted', `TravelMemory ${APP_VERSION}`)),
  );

  const storageBox = h('div.about-storage', h('p.muted', t('保存容量を確認しています…')));
  const page = h('main.page.about',
    section(t('使い方'), h('ol.about-steps',
      h('li', rich(t('**計画**：日程・持ち物を準備します。'))),
      h('li', rich(t('**お金**：支出を記録して、同行者と割り勘・精算します。'))),
      h('li', rich(t('**記録**：旅行中に「いま」を写真付きで残します。'))),
      h('li', rich(t('**アルバム**：写真と動画を日ごとに整理します。'))),
      h('li', rich(t('**作品**：写真から旅アルバムを自動で作ります。スライドショーや動画も作れます。'))),
    )),
    section(t('ホーム画面に追加'), installBlock()),
    section(t('データの保存について'), h('div.form',
      h('p', rich(t('TravelMemory のデータ（旅・記録・写真・動画）は、すべて**お使いの端末のブラウザ内**に保存されます。サーバーには送信されません。'))),
      h('p', rich(t('そのため、ブラウザのデータを消去したり、端末を変えたりするとデータは失われます。**旅が終わったら「バックアップ」**でファイルに保存しておくことをおすすめします。'))),
      storageBox,
    )),
    section(t('プライバシーポリシー'), policy()),
    section(t('利用規約'), terms()),
    h('p.muted.about-foot', t('TravelMemory {version} · 運営: {operator}', { version: APP_VERSION, operator: unset(OPERATOR) })),
  );
  app.append(header, page);
  renderStorage(storageBox);
}

function section(title, body) {
  return h('section.card.about-section', h('h3', title), body);
}

function installBlock() {
  if (isNative()) return h('p', t('アプリ版をお使いです。電波のない場所でも使えます。'));
  if (isPreviewBuild()) return h('p', t('これはお試し用の表示です。ホーム画面への追加やバックアップの保存は、公開版のアプリで使えます。'));
  if (isStandalone()) return h('p', t('ホーム画面から起動しています。オフラインでも使えます。'));
  const box = h('div.form',
    h('p', t('ホーム画面に追加すると、アプリのように起動でき、電波のない場所でも使えます。')),
    h('ul.about-tips',
      h('li', rich(t('**iPhone（Safari）**：共有ボタン → 「ホーム画面に追加」'))),
      h('li', rich(t('**Android（Chrome）**：メニュー → 「アプリをインストール」'))),
      h('li', rich(t('**パソコン（Chrome / Edge）**：アドレスバー右端のインストールボタン'))),
    ),
  );
  if (canInstall()) {
    box.prepend(h('button.btn.primary', {
      style: { alignSelf: 'flex-start' },
      onclick: async () => { if (await promptInstall()) toast(t('インストールしました')); },
    }, icon('download', 16), t('インストール')));
  }
  return box;
}

async function renderStorage(box) {
  const rows = [];
  try {
    const est = await navigator.storage?.estimate?.();
    if (est) rows.push(h('p', t('使用中: {used}（上限の目安: {quota}）', { used: mb(est.usage), quota: mb(est.quota) })));
    const persisted = await navigator.storage?.persisted?.();
    if (persisted) {
      rows.push(h('p.chip.accent', icon('check', 14), t('データは消えにくい設定になっています')));
    } else if (navigator.storage?.persist) {
      rows.push(h('p.muted', t('容量が足りなくなると、ブラウザが古いデータを自動で消すことがあります。')));
      rows.push(h('button.btn.small', {
        style: { alignSelf: 'flex-start' },
        onclick: async () => {
          const ok = await navigator.storage.persist();
          toast(ok ? t('データを消えにくい設定にしました') : t('ブラウザに許可されませんでした。ホーム画面に追加すると許可されやすくなります'), 4000);
          renderStorage(box);
        },
      }, t('データを消えにくくする')));
    }
  } catch { /* 非対応 */ }
  box.replaceChildren(...(rows.length ? rows : [h('p.muted', t('このブラウザでは保存容量を確認できません。'))]));
}

const mb = (b) => (b == null ? t('不明') : b > 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : `${(b / 1048576).toFixed(1)} MB`);

/** プライバシーポリシー本文（privacy.html の公開ページでも使う） */
export function policy() {
  return h('div.about-legal',
    transNote(),
    h('p', t('{operator}（以下「運営者」）は、TravelMemory（以下「本アプリ」）における利用者の情報の取り扱いを次のとおり定めます。', { operator: unset(OPERATOR) })),
    h('h4', t('1. 取得する情報')),
    h('p', t('本アプリは、利用者が入力・追加した情報（旅の計画、記録、お金の記録、写真・動画など）を利用者の端末内にのみ保存します。運営者がこれらの情報を取得・閲覧することはなく、アカウント登録やアクセス解析も行いません。ただし、アプリ版では「2. 広告」のとおり、広告を配信するために端末の情報が広告配信事業者に送信されます。')),
    h('h4', t('2. 広告（アプリ版）')),
    h('p', t('Android・iPhone のアプリ版では、ホーム画面に Google LLC の広告配信サービス「Google AdMob」の広告を表示します。広告の表示のため、AdMob の仕組みにより次の情報が端末から Google に送信されます。旅の計画・記録・写真など、利用者がアプリに入力・追加した情報は送信されません。')),
    h('ul.about-tips',
      h('li', rich(t('**送信先**：Google LLC'))),
      h('li', rich(t('**送信される情報**：広告 ID（Android の広告 ID、iPhone の広告識別子 IDFA。iPhone では下の「トラッキングの許可」で許可した場合のみ）、IP アドレス、端末・OS の種類、アプリの情報、広告の表示やタップの記録'))),
      h('li', rich(t('**利用目的**：広告の配信、利用者の興味に合わせた広告（パーソナライズ広告）の表示、広告の効果測定、不正の防止'))),
    ),
    h('p', t('Google による情報の取り扱いは、次のページをご覧ください。')),
    h('ul.about-tips',
      h('li', h('a', { href: 'https://policies.google.com/privacy', target: '_blank', rel: 'noopener' }, t('Google プライバシーポリシー'))),
      h('li', h('a', { href: 'https://policies.google.com/technologies/partner-sites', target: '_blank', rel: 'noopener' }, t('Google のサービスを使用するサイトやアプリから収集した情報の Google による使用'))),
    ),
    h('p', t('iPhone 版では、はじめて広告を表示する前に「トラッキングの許可」（App Tracking Transparency）の確認画面を表示します。許可しない場合、広告識別子（IDFA）は送信されません（広告は表示されます）。選んだ内容は iPhone の「設定」→「プライバシーとセキュリティ」→「トラッキング」でいつでも変更できます。')),
    h('p', t('パーソナライズ広告は、Android では端末の「設定」→「Google」→「広告」で広告 ID を削除・リセットして、iPhone ではトラッキングの許可をオフにして止められます。欧州経済領域（EEA）・英国・スイスでは、広告を表示する前に同意の確認画面を表示します。選んだ内容は本アプリの設定の「広告のプライバシー設定」からいつでも変更できます。')),
    h('p', t('ブラウザで使う Web 版には、現在広告を表示していません。Web 版に広告を表示する場合は、事前に本ポリシーを改定します。')),
    h('h4', t('3. 写真・動画に含まれる情報')),
    h('p', t('写真や動画には、撮影日時や撮影場所（位置情報）などの情報が含まれる場合があります。本アプリは撮影日時を整理のために読み取りますが、ファイルは元のまま端末内に保存されます。バックアップファイルや書き出した動画を他人に渡す際はご注意ください。')),
    h('h4', t('4. 外部サービス')),
    h('p', t('「地図で見る」を押すと Google マップが開きます。その際は Google のプライバシーポリシーが適用されます。')),
    h('p', t('計画の画面の「宿泊先を探す」から楽天トラベル・じゃらん・Booking.com を、「体験・チケットを探す」（ホームにも表示）から KKday を開けます。旅先と日程（KKday は旅先のみ）は、押したときに開くページの URL にだけ含まれ、運営者には送られません。楽天トラベルと KKday へのリンクは広告（アフィリエイトリンク）で、予約されると運営者に報酬が支払われる場合があります。KKday へは、成果を計測する広告サービス（Travelpayouts など）を経由して移動します。開いた先では各サイトのプライバシーポリシーが適用されます。この表示は設定の「宿・体験の提案」で消せます。')),
    h('h4', t('5. データの削除')),
    h('p', t('旅の設定画面から旅ごとに削除できます。ブラウザのサイトデータを消去すると、本アプリのすべてのデータが削除されます。')),
    h('h4', t('6. お問い合わせ・改定')),
    h('p', t('お問い合わせ: {contact}。本ポリシーを改定する場合は、本アプリ内でお知らせします。', { contact: unset(CONTACT) })),
    h('p.muted', t('制定日: {date}', { date: policyDate() })),
    h('p.muted', t('改定日: {date}', { date: policyDate(POLICY_REVISED) })),
  );
}

/** 利用規約本文（privacy.html の公開ページでも使う） */
export function terms() {
  return h('div.about-legal',
    transNote(),
    h('p', t('本規約は、本アプリの利用条件を定めるものです。本アプリを利用した時点で、本規約に同意したものとみなします。')),
    h('h4', t('1. 利用料金')),
    h('p', t('本アプリは無料で利用できます。アプリ版では、運営費にあてるため広告を表示します。')),
    h('h4', t('2. 利用者のコンテンツ')),
    h('p', t('利用者が追加した写真・動画・文章などの権利は利用者に帰属します。他人の著作権・肖像権・プライバシーを侵害するコンテンツは利用しないでください。')),
    h('h4', t('3. データの管理')),
    h('p', t('データは利用者の端末内に保存されます。端末の故障、ブラウザのデータ消去などによるデータの消失について、運営者は責任を負いません。定期的なバックアップをお願いします。')),
    h('h4', t('4. 禁止事項')),
    h('p', t('法令または公序良俗に反する行為、本アプリの運営を妨げる行為を禁止します。')),
    h('h4', t('5. 広告・外部サイト')),
    h('p', t('本アプリに表示される広告や、リンク先の外部サイトの商品・サービスは、各事業者が提供するものです。予約・購入などの取引は利用者と各事業者との間で行われ、運営者は責任を負いません。')),
    h('h4', t('6. 免責・変更')),
    h('p', t('本アプリは現状のまま提供され、特定の目的への適合性や不具合がないことを保証しません。運営者は、予告なく本アプリの内容や本規約を変更・終了することがあります。')),
    h('h4', t('7. 準拠法')),
    h('p', t('本規約は日本法に準拠します。')),
    h('p.muted', t('制定日: {date}', { date: policyDate() })),
  );
}
