// 宿泊先を探す・体験とチケットを探す（計画の画面に出すカード）  接頭辞: sy-
//   宿がまだ決まっていない旅に、旅先と日程を入れた宿の検索ページへのリンクを出す。
//   アプリからは何も送らない（ユーザーが押したときに外部サイトを開くだけ）。
//   楽天トラベルと KKday はアフィリエイト（広告）リンク。じゃらん・Booking.com は提携前なので通常のリンク。
import { db, mediaURL } from '../db.js';
import { h, icon, fmtDate, tripDays, ymd } from '../ui.js';
import { t, lang } from '../i18n.js';

/** 楽天アフィリエイト ID（楽天トラベルのリンクに付ける） */
const RAKUTEN_AFFILIATE_ID = '5a6c58ad.0dfc70b1.5a6c58ae.1480567a';
/** KKday の成果リンク（Travelpayouts のプロジェクト「Mobile app」。u に KKday の好きなページを入れられる） */
const KKDAY_LINK = 'https://tp.media/r?campaign_id=633&marker=817354&p=9074&trs=616667&u=';
/** 設定の「宿・体験の提案」。'off' でどちらのカードも出さない */
export const STAY_KEY = 'tm-stay-suggest';
/** 「宿はもう決まっている」を押した旅の id 一覧 */
const HIDDEN_KEY = 'tm-stay-hidden';
/** 体験のカードで「この旅では表示しない」を押した旅の id 一覧 */
const ACT_HIDDEN_KEY = 'tm-activity-hidden';

const readJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
export const staySuggestOn = () => { try { return localStorage.getItem(STAY_KEY) !== 'off'; } catch { return true; } };
const hiddenTrips = (key = HIDDEN_KEY) => new Set(readJSON(key, []));
const hideTrip = (tripId, key = HIDDEN_KEY) => {
  const s = hiddenTrips(key); s.add(tripId);
  try { localStorage.setItem(key, JSON.stringify([...s])); } catch { /* noop */ }
};

/** 宿泊の予定（カテゴリ「宿泊」）がもう入っているか */
const hasStayPlan = (plans) => plans.some((p) => p.category === '宿泊'); // i18n-ok（保存データのカテゴリ名）

/** じゃらんの検索は Shift_JIS のキーワードしか受け付けないので、ブラウザの TextDecoder から逆引き表を作って変換する */
let sjisMap = null;
function sjisEncode(s) {
  if (!sjisMap) {
    sjisMap = new Map();
    try {
      const dec = new TextDecoder('shift_jis');
      for (let a = 0x81; a <= 0xfc; a++) {
        if (a > 0x9f && a < 0xe0) continue;
        for (let b = 0x40; b <= 0xfc; b++) {
          if (b === 0x7f) continue;
          const c = dec.decode(new Uint8Array([a, b]));
          if (c.length === 1 && c !== '�' && !sjisMap.has(c)) sjisMap.set(c, [a, b]);
        }
      }
    } catch { /* Shift_JIS 非対応の環境ではキーワードなしで開く */ }
  }
  return [...s].map((ch) => {
    if (ch.codePointAt(0) < 0x80) return encodeURIComponent(ch);
    const v = sjisMap.get(ch);
    return v ? v.map((x) => '%' + x.toString(16).toUpperCase().padStart(2, '0')).join('') : '';
  }).join('');
}

const BOOKING_LANG = { ja: 'ja', en: 'en-gb', 'zh-Hant': 'zh-tw', 'zh-Hans': 'zh-cn', ko: 'ko' };

function links(area, inDate, outDate, nights, adults) {
  const [y, m, d] = inDate.split('-').map(Number);
  const [y2, m2, d2] = outDate.split('-').map(Number);
  const q = encodeURIComponent(area);
  const rakuten = `https://kw.travel.rakuten.co.jp/keyword/Search.do?charset=utf-8&f_query=${q}`
    + `&f_nen1=${y}&f_tuki1=${m}&f_hi1=${d}&f_nen2=${y2}&f_tuki2=${m2}&f_hi2=${d2}&f_heya_su=1&f_otona_su=${adults}`;
  return {
    rakuten: `https://hb.afl.rakuten.co.jp/hgc/${RAKUTEN_AFFILIATE_ID}/?pc=${encodeURIComponent(rakuten)}&m=${encodeURIComponent(rakuten)}`,
    jalan: () => `https://www.jalan.net/uw/uwp2011/uww2011init.do?keyword=${sjisEncode(area)}`
      + `&stayYear=${y}&stayMonth=${m}&stayDay=${d}&stayCount=${Math.min(nights, 9)}&roomCount=1&adultNum=${adults}`,
    booking: `https://www.booking.com/searchresults.html?ss=${q}&checkin=${inDate}&checkout=${outDate}`
      + `&group_adults=${adults}&no_rooms=1&lang=${BOOKING_LANG[lang] || 'ja'}`,
  };
}

/**
 * 宿泊先を探すカード。出さない条件のときは null。
 * @param {object} trip
 * @param {object[]} plans
 * @param {() => void} onHide 「宿はもう決まっている」を押したとき
 */
export async function stayCard(trip, plans, onHide) {
  const area = (trip.destination || '').trim();
  const days = tripDays(trip);
  const nights = days.length - 1;
  if (!staySuggestOn() || !area || nights < 1 || trip.endDate < ymd() || hasStayPlan(plans) || hiddenTrips().has(trip.id)) return null;

  const adults = Math.min(Math.max(trip.members?.length || 2, 1), 9);
  const L = links(area, trip.startDate, trip.endDate, nights, adults);
  const cover = trip.coverMediaId ? await db.get('media', trip.coverMediaId) : null;

  // main: 楽天トラベル（アフィリエイト）。広告なのはこれだけなので、PR の表示もここに付ける
  const option = (name, desc, href, main) => h('div.sy-opt',
    h('div.sy-opt-text', h('strong', name, main ? h('span.sy-pr', { title: t('広告（アフィリエイトリンク）') }, 'PR') : null), h('small', desc)), // i18n-ok（広告表示の記号）
    h('a.sy-btn' + (main ? '.main' : ''), {
      href: typeof href === 'function' ? '#' : href, target: '_blank', rel: 'noopener noreferrer sponsored',
      // じゃらんは押したときに URL を作る（Shift_JIS 変換表を必要なときだけ作るため）
      onclick: typeof href === 'function' ? (e) => { e.currentTarget.href = href(); } : null,
    }, t('{name}で探す', { name }), icon('external', 16)));

  return h('section.sy-card', { 'aria-label': t('宿泊先を探す') },
    h('div.sy-head', h('h2', t('宿泊先を探す'))),
    h('div.sy-photo' + (cover && cover.type === 'image' ? '' : '.empty'),
      cover && cover.type === 'image' ? { style: { backgroundImage: `url(${mediaURL(cover, 'thumb')})` } } : {},
      cover && cover.type === 'image' ? null : icon('bed', 34),
      h('span.sy-tag', icon('map', 14), t('旅行先に連動'))),
    h('h3.sy-title', t('{area}のおすすめ宿泊先', { area })),
    h('p.sy-meta', icon('clock', 14), t('{from} – {to}・{nights}泊・大人{n}名', { from: fmtDate(trip.startDate), to: fmtDate(trip.endDate), nights, n: adults })),
    h('p.sy-lead', t('旅行日程と目的地に合わせて、宿泊先を探してみましょう。')),
    h('div.sy-opts',
      option(t('楽天トラベル'), t('国内ホテル・旅館を探す'), L.rakuten, true),
      option(t('じゃらん'), t('温泉旅館・国内宿泊を探す'), L.jalan),
      option('Booking.com', t('海外ホテル・宿泊施設を探す'), L.booking)), // i18n-ok（サービス名）
    h('p.sy-note', t('予約・支払いは各サイトで行います。')),
    h('button.sy-hide', { type: 'button', onclick: () => { hideTrip(trip.id); onHide?.(); } }, t('宿はもう決まっている')),
  );
}

const KKDAY_LANG = { ja: 'ja', en: 'en', 'zh-Hant': 'zh-tw', 'zh-Hans': 'zh-cn', ko: 'ko' };

/** 旅先の名前で KKday を検索するページへの成果リンク（日程は送らない） */
function kkdayLink(area) {
  const word = encodeURIComponent(area.replace(/[/／\\]+/g, ' ').trim());
  return KKDAY_LINK + encodeURIComponent(`https://www.kkday.com/${KKDAY_LANG[lang] || 'ja'}/product/productlist/${word}`);
}

/** サンプルのままの旅か（名前を変えたら自分の旅とみなす）。sampleTitle が無い 1.0.4 以前のサンプルは今の言語の名前で見分ける */
const isSample = (trip) => trip.title === (trip.sampleTitle || t('サンプル: 京都 紅葉旅'));

/** 体験の提案を出してよい旅か（設定オン・サンプルでない・旅先あり・終わっていない・この旅で非表示にしていない） */
function canSuggestActivity(trip) {
  const end = trip.endDate || trip.startDate;
  return staySuggestOn() && !isSample(trip) && !!(trip.destination || '').trim() && !(end && end < ymd()) && !hiddenTrips(ACT_HIDDEN_KEY).has(trip.id);
}

/** ホームに出すのは出発の何日前からか */
const HOME_DAYS = 30;

/** ホームの「次の旅」カードの下に出す 1 行のリンク（出発 30 日前〜旅行中）。出さないときは null */
export function activityRow(trip) {
  if (!trip?.startDate || !canSuggestActivity(trip)) return null;
  const from = new Date(trip.startDate + 'T00:00:00');
  from.setDate(from.getDate() - HOME_DAYS);
  if (ymd() < ymd(from)) return null;
  const area = trip.destination.trim();
  return h('a.sy-row', { href: kkdayLink(area), target: '_blank', rel: 'noopener noreferrer sponsored' },
    h('span.sy-row-text', t('{area}の体験・チケットを探す', { area })),
    h('span.sy-pr', { title: t('広告（アフィリエイトリンク）') }, 'PR'), icon('external', 16)); // i18n-ok（広告表示の記号）
}

/**
 * 体験・チケットを探すカード（日程表の下に出す）。出さない条件のときは null。
 * @param {object} trip
 * @param {() => void} onHide 「この旅では表示しない」を押したとき
 */
export function activityCard(trip, onHide) {
  if (!canSuggestActivity(trip)) return null;
  const area = trip.destination.trim();

  return h('section.sy-act', { 'aria-label': t('体験・チケットを探す') },
    h('div.sy-act-head', h('h3', t('体験・チケットを探す')), h('span.sy-pr', { title: t('広告（アフィリエイトリンク）') }, 'PR')), // i18n-ok（広告表示の記号）
    h('p.sy-lead', t('{area}のツアー・体験・入場券を KKday で探せます。', { area })),
    h('a.sy-btn', { href: kkdayLink(area), target: '_blank', rel: 'noopener noreferrer sponsored' }, t('{name}で探す', { name: 'KKday' }), icon('external', 16)),
    h('p.sy-note', t('予約・支払いは各サイトで行います。')),
    h('button.sy-hide', { type: 'button', onclick: () => { hideTrip(trip.id, ACT_HIDDEN_KEY); onHide?.(); } }, t('この旅では表示しない')),
  );
}
