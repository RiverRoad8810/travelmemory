// 公開用のプライバシーポリシー・利用規約ページ（privacy.html）。Google Play などに載せる URL 用
//   本文はアプリ内の「このアプリについて」と同じもの（js/about.js の policy / terms）を表示する。表示言語は端末の言語
import { h, icon } from './ui.js';
import { t, lang } from './i18n.js';
import { policy, terms } from './about.js';

document.documentElement.lang = lang;
document.title = `${t('プライバシーポリシー')} · TravelMemory`;
const section = (title, body) => h('section.card.about-section', h('h2', title), body);
document.body.append(
  h('header.topbar.page-bar', h('a.brand', { href: './' }, h('span.brand-name', 'TravelMemory'), h('span.brand-sub', t('トラメモ')))),
  h('main.page.about.legal-page',
    section(t('プライバシーポリシー'), policy()),
    section(t('利用規約'), terms()),
    h('p.muted.about-foot', h('a', { href: './' }, icon('back', 14), t('アプリを開く')))),
);
