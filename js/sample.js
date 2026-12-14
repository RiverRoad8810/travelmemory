// サンプルの旅（初回起動時・「サンプルを追加」で生成）。写真は canvas で描いた風景イラスト。
import { db, addMediaFiles } from './db.js';
import { ymd } from './ui.js';
import { t } from './i18n.js';
// 旅名・予定・日記などは作成したときの表示言語で作る（カテゴリ・気分は保存データなので日本語キー / 英字キーのまま）

const SCENES = [
  { name: t('清水の舞台'), sky: ['#f6c28b', '#e2725b'], sun: '#fff1c1', hills: ['#9b3d2f', '#6e2a24', '#3d1a1c'], leaves: '#e8572e', caption: t('清水の舞台から。紅葉が見頃でした') },
  { name: t('嵐山の竹林'), sky: ['#cfe8d5', '#7fb59a'], sun: '#f7f7e8', hills: ['#4f7d5c', '#2f5a3e', '#1b3a28'], bamboo: true, caption: t('竹林の小径。朝いちばんは人が少ない') },
  { name: t('鴨川の夕暮れ'), sky: ['#fbd3a5', '#b36aa0'], sun: '#ffe2b0', hills: ['#6b4a7a', '#4a3360', '#2b1f3f'], river: true, caption: t('鴨川で夕焼け') },
  { name: t('伏見稲荷'), sky: ['#ffe0c2', '#f29e6b'], sun: '#fff5dc', hills: ['#a33b2b', '#7a2a22', '#3f1d1a'], torii: true, caption: t('千本鳥居をくぐって') },
  { name: t('金閣寺'), sky: ['#bfe1f2', '#5c9fcb'], sun: '#ffffff', hills: ['#5a7f4a', '#3d5f35', '#223d22'], pond: true, caption: t('鏡湖池に映る金閣') },
  { name: t('南禅寺の湯豆腐'), sky: ['#efe4d2', '#c9a77c'], sun: '#fffaf0', hills: ['#8a6b4a', '#6b4f36', '#3e2d1f'], tofu: true, caption: t('あたたかい湯豆腐ランチ') },
  { name: t('祇園の夜'), sky: ['#2a2f5a', '#0f1230'], sun: '#f4f1d0', hills: ['#3a2b45', '#261c30', '#120d18'], lanterns: true, caption: t('花見小路の灯り') },
  { name: t('哲学の道'), sky: ['#fde3c4', '#f0a868'], sun: '#fff7e6', hills: ['#b5552e', '#8a3d22', '#4a2318'], leaves: '#f2a03d', caption: t('哲学の道をのんびり散歩') },
];

function rand(seed) { let s = seed; return () => (s = (s * 9301 + 49297) % 233280) / 233280; }

function drawScene(sc, i) {
  const W = 1600, H = 1066;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true }); const r = rand(i * 97 + 13); // 最後に getImageData で読むので CPU で描く
  const sky = g.createLinearGradient(0, 0, 0, H * 0.75);
  sky.addColorStop(0, sc.sky[1]); sky.addColorStop(1, sc.sky[0]);
  g.fillStyle = sky; g.fillRect(0, 0, W, H);
  // 太陽/月（やわらかい光のにじみ）
  const sx = W * (0.25 + r() * 0.5), sy = H * (0.2 + r() * 0.15), sr = 60 + r() * 30;
  const glow = g.createRadialGradient(sx, sy, sr * 0.6, sx, sy, sr * 5);
  glow.addColorStop(0, sc.sun); glow.addColorStop(1, 'rgba(255,255,255,0)');
  g.globalAlpha = 0.55; g.fillStyle = glow; g.fillRect(0, 0, W, H);
  g.globalAlpha = 0.95; g.fillStyle = sc.sun; g.beginPath(); g.arc(sx, sy, sr, 0, Math.PI * 2); g.fill();
  g.globalAlpha = 1;
  // 山並み（3 層）。奥ほど空気でかすむ（層の間に空の色のもや）
  sc.hills.forEach((col, k) => {
    if (k > 0) {
      const haze = g.createLinearGradient(0, H * (0.3 + k * 0.13), 0, H);
      haze.addColorStop(0, 'rgba(255,255,255,0)'); haze.addColorStop(1, sc.sky[0]);
      g.globalAlpha = 0.28; g.fillStyle = haze; g.fillRect(0, 0, W, H); g.globalAlpha = 1;
    }
    g.fillStyle = col; g.beginPath(); g.moveTo(0, H);
    const base = H * (0.45 + k * 0.13);
    for (let x = 0; x <= W; x += 24) g.lineTo(x, base - Math.sin(x / (180 + k * 60) + i + k) * (60 - k * 12) - Math.sin(x / 37 + k) * 6 - r() * 10);
    g.lineTo(W, H); g.closePath(); g.fill();
  });
  if (sc.leaves) { // 紅葉の葉（奥は小さくくっきり、手前は大きくぼかす = 写真のボケ）
    // ctx.filter の blur は重く、描けない端末もあるので使わない
    for (let n = 0; n < 70; n++) {
      const near = r() < 0.25;
      const alpha = near ? 0.55 : 0.4 + r() * 0.4;
      const x = r() * W, y = r() * H * (near ? 1 : 0.7), rad = near ? 26 + r() * 30 : 3 + r() * 7;
      g.globalAlpha = alpha;
      if (near) { // 縁を少しずつ透明にした円で、ぼかしに見せる
        const soft = g.createRadialGradient(x, y, rad - 16, x, y, rad + 16);
        soft.addColorStop(0, sc.leaves); soft.addColorStop(0.5, `${sc.leaves}80`); soft.addColorStop(1, `${sc.leaves}00`);
        g.fillStyle = soft;
      } else g.fillStyle = sc.leaves;
      g.beginPath(); g.arc(x, y, near ? rad + 16 : rad, 0, Math.PI * 2); g.fill();
    }
    g.globalAlpha = 1;
  }
  if (sc.bamboo) {
    for (let n = 0; n < 22; n++) {
      const x = r() * W, w = 14 + r() * 22;
      g.fillStyle = `rgba(30,70,40,${0.5 + r() * 0.5})`; g.fillRect(x, 0, w, H);
      g.fillStyle = 'rgba(0,0,0,.25)';
      for (let y = 80 + r() * 60; y < H; y += 140 + r() * 40) g.fillRect(x, y, w, 5);
    }
  }
  if (sc.river) {
    const rv = g.createLinearGradient(0, H * 0.78, 0, H);
    rv.addColorStop(0, 'rgba(255,210,170,.75)'); rv.addColorStop(1, 'rgba(90,60,110,.9)');
    g.fillStyle = rv; g.fillRect(0, H * 0.8, W, H * 0.2);
  }
  if (sc.torii) {
    for (let n = 0; n < 7; n++) {
      const s = 1 - n * 0.12, cx = W / 2, top = H * 0.3 + n * 40, w = 700 * s, h = 640 * s;
      g.fillStyle = n % 2 ? '#c2361f' : '#d9452b';
      g.fillRect(cx - w / 2, top, w, 34 * s); g.fillRect(cx - w / 2 + 40 * s, top + 70 * s, w - 80 * s, 22 * s);
      g.fillRect(cx - w / 2 + 70 * s, top, 34 * s, h); g.fillRect(cx + w / 2 - 104 * s, top, 34 * s, h);
    }
  }
  if (sc.pond) {
    g.fillStyle = 'rgba(90,150,190,.85)'; g.fillRect(0, H * 0.72, W, H * 0.28);
    g.fillStyle = '#d4a63a'; g.fillRect(W * 0.42, H * 0.5, W * 0.16, H * 0.2);
    g.fillStyle = '#3b2a1a'; g.beginPath(); g.moveTo(W * 0.38, H * 0.5); g.lineTo(W * 0.5, H * 0.42); g.lineTo(W * 0.62, H * 0.5); g.fill();
    g.globalAlpha = 0.35; g.fillStyle = '#d4a63a'; g.fillRect(W * 0.42, H * 0.72, W * 0.16, H * 0.16); g.globalAlpha = 1;
  }
  if (sc.tofu) {
    g.fillStyle = '#3a2a1e'; g.beginPath(); g.ellipse(W / 2, H * 0.72, 480, 170, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#f3efe6';
    for (let n = 0; n < 6; n++) g.fillRect(W / 2 - 300 + (n % 3) * 210, H * 0.62 + Math.floor(n / 3) * 90, 170, 70);
  }
  if (sc.lanterns) {
    for (let n = 0; n < 9; n++) {
      const x = 120 + n * 175, y = H * 0.45 + Math.sin(n) * 30;
      const lg = g.createRadialGradient(x, y, 5, x, y, 90);
      lg.addColorStop(0, 'rgba(255,200,120,.9)'); lg.addColorStop(1, 'rgba(255,160,80,0)');
      g.fillStyle = lg; g.fillRect(x - 90, y - 90, 180, 180);
      g.fillStyle = '#ffcf8a'; g.beginPath(); g.ellipse(x, y, 26, 36, 0, 0, Math.PI * 2); g.fill();
    }
  }
  // 周辺減光
  const v = g.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, H * 0.9);
  v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,.4)');
  g.fillStyle = v; g.fillRect(0, 0, W, H);
  // フィルムの粒子
  const img = g.getImageData(0, 0, W, H), d = img.data;
  for (let p = 0; p < d.length; p += 4) { const n = (Math.random() - 0.5) * 18; d[p] += n; d[p + 1] += n; d[p + 2] += n; }
  g.putImageData(img, 0, 0);
  return new Promise((res) => c.toBlob(res, 'image/jpeg', 0.86));
}

/** 1 枚描く。端末の描画が一時的に止まって失敗したときは少し待ってやり直し、だめなら null（その写真なしで続ける） */
async function drawSafely(sc, i) {
  for (let n = 0; n < 3; n++) {
    if (n) await new Promise((res) => setTimeout(res, 700 * n));
    try { const blob = await drawScene(sc, i); if (blob) return blob; } catch (e) { console.warn('サンプル写真を描けませんでした', i, e); }
  }
  return null;
}

/** サンプルの旅を作成し trip を返す。旅程は今日から 2 週間後の 2 泊 3 日 */
export async function createSampleTrip() {
  const start = new Date(); start.setDate(start.getDate() + 14);
  const d = (n) => { const x = new Date(start); x.setDate(x.getDate() + n); return x; };
  const day = (n) => ymd(d(n));
  const at = (n, hh, mm = 0) => { const x = d(n); x.setHours(hh, mm, 0, 0); return x; };

  const trip = await db.put('trips', {
    title: t('サンプル: 京都 紅葉旅'), sampleTitle: t('サンプル: 京都 紅葉旅'), destination: t('京都'), startDate: day(0), endDate: day(2),
    budget: 80000, notes: t('これはサンプルデータです。自由に編集・削除できます。'), createdAt: new Date().toISOString(),
    members: [{ id: 'me', name: t('わたし'), color: 'coral' }, { id: 'friend', name: t('ともだち'), color: 'sky' }],
  });

  // お金タブ: 出発前に払った予約など（2 人で割り勘）
  const ago = (n) => { const x = new Date(); x.setDate(x.getDate() - n); return ymd(x); };
  const expenses = [
    [ago(6), t('新幹線の予約（行き・2人分）'), 28340, 'me', '移動'], // i18n-ok（カテゴリは保存データなので日本語キーのまま）
    [ago(5), t('ホテル予約（2泊）'), 32000, 'friend', '宿泊'], // i18n-ok（カテゴリは保存データなので日本語キーのまま）
    [ago(2), t('旅行ガイドブック'), 1430, 'friend', '買い物'], // i18n-ok（カテゴリは保存データなので日本語キーのまま）
    [ago(1), t('夕食の予約金'), 3000, 'me', '食事'], // i18n-ok（カテゴリは保存データなので日本語キーのまま）
  ];
  for (const [date, title, amount, payerId, category] of expenses) {
    await db.put('expenses', { tripId: trip.id, date, title, amount, currency: 'JPY', payerId, splitWith: ['me', 'friend'], category, memo: '', createdAt: new Date().toISOString() });
  }

  const plans = [
    [0, '08:30', t('新幹線で京都へ'), t('東京駅'), '移動', 14170], // i18n-ok（カテゴリは保存データなので日本語キーのまま）
    [0, '11:00', t('清水寺'), t('清水寺'), '観光', 500], // i18n-ok（カテゴリは保存データなので日本語キーのまま）
    [0, '12:30', t('湯豆腐ランチ'), t('南禅寺 順正'), '食事', 3500], // i18n-ok（カテゴリは保存データなので日本語キーのまま）
    [0, '15:00', t('哲学の道を散歩'), t('哲学の道'), '観光', 0], // i18n-ok（カテゴリは保存データなので日本語キーのまま）
    [0, '18:00', t('ホテルにチェックイン'), t('京都駅周辺'), '宿泊', 16000], // i18n-ok（カテゴリは保存データなので日本語キーのまま）
    [1, '07:30', t('嵐山の竹林'), t('竹林の小径'), '観光', 0], // i18n-ok（カテゴリは保存データなので日本語キーのまま）
    [1, '10:30', t('金閣寺'), t('金閣寺'), '観光', 500], // i18n-ok（カテゴリは保存データなので日本語キーのまま）
    [1, '17:00', t('鴨川で夕焼け'), t('鴨川デルタ'), '観光', 0], // i18n-ok（カテゴリは保存データなので日本語キーのまま）
    [1, '19:00', t('祇園で夕食'), t('花見小路'), '食事', 6000], // i18n-ok（カテゴリは保存データなので日本語キーのまま）
    [2, '08:00', t('伏見稲荷大社'), t('伏見稲荷大社'), '観光', 0], // i18n-ok（カテゴリは保存データなので日本語キーのまま）
    [2, '12:00', t('お土産を買う'), t('京都駅 八条口'), '買い物', 5000], // i18n-ok（カテゴリは保存データなので日本語キーのまま）
    [2, '15:00', t('新幹線で帰宅'), t('京都駅'), '移動', 14170], // i18n-ok（カテゴリは保存データなので日本語キーのまま）
  ];
  for (const [n, time, title, place, category, cost] of plans) {
    await db.put('plans', { tripId: trip.id, date: day(n), time, title, place, category, cost, memo: '', done: false, order: 0 });
  }
  const pack = [t('身分証'), t('財布'), t('スマホ充電器'), t('モバイルバッテリー'), t('歩きやすい靴'), t('羽織るもの'), t('折りたたみ傘')];
  for (let i = 0; i < pack.length; i++) await db.put('packing', { tripId: trip.id, text: pack[i], checked: i < 3, order: i });

  // 写真（日ごとに撮影時刻を割り当て）
  const when = [at(0, 11, 20), at(1, 7, 50), at(1, 17, 30), at(2, 8, 40), at(1, 10, 50), at(0, 12, 45), at(1, 20, 10), at(0, 15, 30)];
  const photos = []; // SCENES と同じ並び。描けなかった・容量不足で入らなかった写真は undefined
  for (let i = 0; i < SCENES.length; i++) {
    const blob = await drawSafely(SCENES[i], i);
    if (!blob) continue;
    const [m] = await addMediaFiles(trip.id, [new File([blob], `kyoto-${i + 1}.jpg`, { type: 'image/jpeg', lastModified: when[i].getTime() })]);
    if (!m) continue;
    Object.assign(m, { takenAt: when[i].toISOString(), caption: SCENES[i].caption, favorite: [0, 2, 3].includes(i), tags: [SCENES[i].name] });
    photos[i] = await db.put('media', m);
  }
  const cover = photos.find(Boolean);
  if (cover) { trip.coverMediaId = cover.id; await db.put('trips', trip); }

  const entries = [
    [at(0, 11, 25), t('清水の舞台に到着！紅葉がちょうど見頃。'), t('清水寺'), 'wow', [0]],
    [at(0, 12, 50), t('湯豆腐がやさしい味でおいしかった。'), t('南禅寺 順正'), 'yum', [5]],
    [at(0, 15, 40), t('哲学の道は落ち葉のじゅうたん。'), t('哲学の道'), 'relax', [7]],
    [at(1, 8, 0), t('早起きして竹林へ。静かで最高。'), t('竹林の小径'), 'fun', [1]],
    [at(1, 17, 40), t('鴨川の夕焼けがきれいすぎる'), t('鴨川デルタ'), 'best', [2, 6]],
    [at(2, 8, 50), t('千本鳥居、思ったより長い！'), t('伏見稲荷大社'), 'wow', [3]],
  ];
  for (const [dt, text, place, mood, idx] of entries) {
    await db.put('entries', { tripId: trip.id, datetime: dt.toISOString(), text, place, mood, mediaIds: idx.map((k) => photos[k]?.id).filter(Boolean) });
  }
  return trip;
}
