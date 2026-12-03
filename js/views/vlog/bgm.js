// 内蔵 BGM: OfflineAudioContext でオリジナル曲をその場で合成し、WAV の Blob を返す。
// 外部音源・ダウンロードなし。乱数はシード固定なので、同じ曲はいつも同じ音になる。
//
//   const blob = await renderBgm('pop', 60);   // 60 秒の WAV（最初と最後はフェード）
//   vlog.bgm = blob; vlog.bgmName = bgmLabel('pop'); vlog.bgmBuiltin = 'pop';
import { t as tr } from '../../i18n.js';

// キー（pop / calm / genki）は保存値なので変えない。label・desc は表示用に訳す
export const BGM_TRACKS = {
  pop:   { label: tr('ポップ'),   desc: tr('明るく軽快（120BPM）') },
  calm:  { label: tr('しっとり'), desc: tr('やさしいピアノとパッド（70BPM）') },
  genki: { label: tr('元気'),     desc: tr('ノリのいいビート（140BPM）') },
};
export const bgmLabel = (key) => tr('内蔵BGM「{name}」', { name: BGM_TRACKS[key]?.label || key });

const SR = 24000; // モノラル 24kHz（約 48KB/秒）

/** 再現可能な乱数（mulberry32） */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hz = (midi) => 440 * Math.pow(2, (midi - 69) / 12);

// ---- 曲の設計（コード進行は MIDI ノート番号。ルート + 構成音） ----
const SONGS = {
  pop: {
    bpm: 120, seed: 1201, level: 0.55,
    // C → G → Am → F（よくある I–V–vi–IV）
    chords: [[48, 60, 64, 67], [43, 59, 62, 67], [45, 60, 64, 69], [41, 60, 65, 69]],
    scale: [72, 74, 76, 79, 81, 84], // C メジャー・ペンタトニック
  },
  calm: {
    bpm: 70, seed: 702, level: 1.2,
    // Fmaj7 → Em7 → Dm7 → Cmaj7
    chords: [[41, 57, 60, 64, 65], [40, 55, 59, 62, 64], [38, 57, 60, 62, 65], [36, 55, 59, 60, 64]],
    scale: [69, 72, 74, 76, 79, 81],
  },
  genki: {
    bpm: 140, seed: 1403, level: 0.5,
    // A → E → F#m → D
    chords: [[45, 61, 64, 69], [40, 59, 64, 68], [42, 61, 66, 69], [38, 62, 66, 69]],
    scale: [73, 76, 78, 80, 81, 85, 88], // A メジャー寄りのペンタ
  },
};

/** 1 小節 4 拍のメロディ（16 分音符のグリッド上に音を置く）を作る */
function makeMotif(r, scale, steps, density) {
  const out = [];
  let idx = Math.floor(r() * scale.length);
  for (let s = 0; s < steps; s++) {
    const strong = s % 4 === 0;
    if (r() < (strong ? density + 0.25 : density * 0.6)) {
      idx = Math.max(0, Math.min(scale.length - 1, idx + Math.round((r() - 0.5) * 3)));
      out.push({ step: s, note: scale[idx], len: strong && r() < 0.5 ? 2 : 1 });
    }
  }
  return out;
}

/**
 * 曲を合成して WAV Blob を返す
 * @param {'pop'|'calm'|'genki'} key
 * @param {number} seconds 欲しい長さ（秒）
 * @param {{fadeIn?:number, fadeOut?:number}} [opt]
 */
export async function renderBgm(key, seconds, { fadeIn = 0.4, fadeOut = 2.5 } = {}) {
  const song = SONGS[key] || SONGS.pop;
  const dur = Math.max(3, Math.min(600, seconds));
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OAC) throw new Error(tr('このブラウザは BGM の生成に対応していません'));
  const ctx = new OAC(1, Math.ceil(dur * SR), SR);
  const r = rng(song.seed);
  const beat = 60 / song.bpm;
  const bar = beat * 4;

  // 出力: マスター → コンプレッサー → 出力（音割れ防止）
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -12; comp.ratio.value = 8; comp.attack.value = 0.005; comp.release.value = 0.2;
  const master = ctx.createGain();
  master.gain.setValueAtTime(0, 0);
  master.gain.linearRampToValueAtTime(song.level, Math.min(fadeIn, dur / 4));
  master.gain.setValueAtTime(song.level, Math.max(fadeIn, dur - fadeOut));
  master.gain.linearRampToValueAtTime(0, dur);
  master.connect(comp).connect(ctx.destination);

  // シード付きノイズ（ドラム用）
  const noise = ctx.createBuffer(1, SR, SR);
  { const d = noise.getChannelData(0); const nr = rng(song.seed + 7); for (let i = 0; i < d.length; i++) d[i] = nr() * 2 - 1; }

  // 共通の短い残響っぽさ（フィードバックディレイ）
  const delay = ctx.createDelay(1);
  delay.delayTime.value = beat * 0.75;
  const fb = ctx.createGain(); fb.gain.value = key === 'calm' ? 0.38 : 0.22;
  const wet = ctx.createGain(); wet.gain.value = key === 'calm' ? 0.35 : 0.18;
  delay.connect(fb).connect(delay);
  delay.connect(wet).connect(master);

  // ---- 楽器 ----
  const env = (g, t, a, peak, d, sustain = 0) => {
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0001, sustain || 0.0001), t + a + d);
  };
  const tone = (type, f, t, len, vol, { a = 0.005, cutoff = 0, send = 0, detune = 0 } = {}) => {
    if (t >= dur) return;
    const o = ctx.createOscillator();
    o.type = type; o.frequency.value = f; if (detune) o.detune.value = detune;
    const g = ctx.createGain();
    env(g, t, a, vol, len);
    let node = o.connect(g);
    if (cutoff) { const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = cutoff; node = g.connect(lp); }
    node.connect(master);
    if (send) { const s = ctx.createGain(); s.gain.value = send; node.connect(s).connect(delay); }
    o.start(t); o.stop(Math.min(dur, t + a + len + 0.05));
  };
  const pad = (f, t, len, vol) => {
    if (t >= dur) return;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + len * 0.35);
    g.gain.linearRampToValueAtTime(vol * 0.8, t + len * 0.8);
    g.gain.linearRampToValueAtTime(0, t + len + 0.6);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900;
    g.connect(lp).connect(master);
    for (const dt of [-7, 7]) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = dt;
      o.connect(g); o.start(t); o.stop(Math.min(dur, t + len + 0.7));
    }
  };
  const kick = (t, vol = 0.9) => {
    if (t >= dur) return;
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
    const g = ctx.createGain(); env(g, t, 0.002, vol, 0.25);
    o.connect(g).connect(master); o.start(t); o.stop(Math.min(dur, t + 0.3));
  };
  const hit = (t, { vol, len, type, freq }) => {
    if (t >= dur) return;
    const s = ctx.createBufferSource(); s.buffer = noise;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq;
    const g = ctx.createGain(); env(g, t, 0.001, vol, len);
    s.connect(f).connect(g).connect(master);
    s.start(t, (t * 7.31) % 0.5); s.stop(Math.min(dur, t + len + 0.02));
  };
  const snare = (t, vol = 0.35) => { hit(t, { vol, len: 0.14, type: 'bandpass', freq: 1800 }); tone('triangle', 190, t, 0.08, vol * 0.6); };
  const hat = (t, vol = 0.12, open = false) => hit(t, { vol, len: open ? 0.16 : 0.035, type: 'highpass', freq: 7000 });

  // ---- 曲の組み立て ----
  const motifs = [makeMotif(r, song.scale, 16, key === 'calm' ? 0.22 : 0.35), makeMotif(r, song.scale, 16, key === 'calm' ? 0.22 : 0.35)];
  const nBars = Math.ceil(dur / bar);
  const scheduleBar = (b) => {
    const t0 = b * bar;
    const ch = song.chords[b % song.chords.length];
    const [root, ...notes] = ch;
    const section = Math.floor(b / 8) % 2;        // 8 小節ごとに A / B
    const intro = b < 2;                           // 最初の 2 小節は控えめに
    const motif = motifs[(Math.floor(b / 2) + section) % 2];

    if (key === 'pop') {
      for (let i = 0; i < 8; i++) { // 8 分のアルペジオ（プラック）
        const n = notes[(i + (i > 3 ? 1 : 0)) % notes.length] + (i % 4 === 3 ? 12 : 0);
        tone('triangle', hz(n), t0 + i * beat / 2, 0.22, 0.13, { send: 0.3 });
        tone('square', hz(n), t0 + i * beat / 2, 0.08, 0.025, { cutoff: 2400 });
      }
      for (let i = 0; i < 4; i++) tone('triangle', hz(root - 12 + (i === 3 ? 7 : 0)), t0 + i * beat, beat * 0.8, 0.32, { cutoff: 600 });
      if (!intro) {
        kick(t0); kick(t0 + beat * 2); if (b % 2) kick(t0 + beat * 2.5, 0.6);
        snare(t0 + beat); snare(t0 + beat * 3);
        for (let i = 0; i < 8; i++) hat(t0 + i * beat / 2, i % 2 ? 0.07 : 0.11);
        if (section === 1 || b % 4 >= 2) for (const m of motif) tone('square', hz(m.note), t0 + m.step * beat / 4, m.len * beat / 4 + 0.1, 0.05, { cutoff: 3200, send: 0.4 });
      }
    } else if (key === 'calm') {
      for (const n of notes) pad(hz(n), t0, bar, 0.035);
      tone('sine', hz(root - 12), t0, bar * 0.9, 0.22, { a: 0.08 });
      // ピアノ風: サイン + 倍音、ゆっくり減衰
      const arp = [0, 1.5, 2, 3];
      arp.forEach((p, i) => {
        if (intro && i > 1) return;
        const n = notes[(i + b) % notes.length] + 12;
        tone('sine', hz(n), t0 + p * beat, 1.6, 0.12, { send: 0.5 });
        tone('triangle', hz(n * 1 + 12), t0 + p * beat, 0.7, 0.02);
      });
      if (!intro && section === 1) for (const m of motif) tone('sine', hz(m.note), t0 + m.step * beat / 4, 1.2, 0.08, { a: 0.01, send: 0.6 });
      if (!intro && b % 2 === 0) hat(t0 + beat * 2, 0.025, true);
    } else { // genki
      for (let i = 0; i < 8; i++) tone('sawtooth', hz(root - 12 + (i % 2 ? 12 : 0)), t0 + i * beat / 2, beat / 2 * 0.8, 0.13, { cutoff: 900 });
      for (let i = 0; i < 4; i++) for (const n of notes.slice(0, 3)) tone('square', hz(n), t0 + i * beat + beat / 2, 0.09, 0.03, { cutoff: 2600 });
      if (!intro) {
        for (let i = 0; i < 4; i++) kick(t0 + i * beat, 0.85);
        snare(t0 + beat, 0.4); snare(t0 + beat * 3, 0.4); if (b % 4 === 3) { snare(t0 + beat * 3.5, 0.3); snare(t0 + beat * 3.75, 0.3); }
        for (let i = 0; i < 16; i++) hat(t0 + i * beat / 4, i % 4 === 2 ? 0.1 : 0.05, i % 4 === 2);
        for (const m of motif) tone('square', hz(m.note), t0 + m.step * beat / 4, m.len * beat / 4 + 0.05, 0.055, { cutoff: 3600, send: 0.25 });
      } else {
        for (let i = 0; i < 8; i++) hat(t0 + i * beat / 2, 0.06);
      }
    }
  };

  // ノードを全部先に作ると描画が「ノード数 × 時間」で重くなるので、
  // suspend() で少し先の小節だけを都度スケジュールする（非対応ブラウザは一括）
  const AHEAD = 2;
  if (typeof ctx.suspend === 'function') {
    for (let b = 0; b < Math.min(AHEAD, nBars); b++) scheduleBar(b);
    for (let b = AHEAD; b < nBars; b++) {
      const at = Math.floor(((b - AHEAD + 1) * bar * SR) / 128) * 128 / SR;
      if (at >= dur) break;
      ctx.suspend(at).then(() => { scheduleBar(b); ctx.resume(); });
    }
  } else {
    for (let b = 0; b < nBars; b++) scheduleBar(b);
  }

  const buf = await ctx.startRendering();
  return encodeWav(buf.getChannelData(0), SR);
}

/** Float32（モノラル）→ 16bit PCM WAV */
export function encodeWav(data, sampleRate) {
  const n = data.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0, o = 44; i < n; i++, o += 2) {
    const s = Math.max(-1, Math.min(1, data[i]));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}
