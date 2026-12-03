// Vlog 書き出し: canvas.captureStream + Web Audio → MediaRecorder（実時間）
import { addMediaFiles } from '../../db.js';
import { h, modal, toast, fmtDuration } from '../../ui.js';
import { t as tr } from '../../i18n.js';
import { saveOrShare, isNative } from '../../native.js';

const CANDIDATES = [
  // 注: avc1.42E01E（Baseline L3.0）は 720x1280 を符号化できず EncodingError になるため指定しない
  'video/mp4;codecs=avc1,mp4a',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp9',
  'video/webm',
];

export function pickMime() {
  if (typeof MediaRecorder === 'undefined') return null;
  for (const m of CANDIDATES) {
    try { if (MediaRecorder.isTypeSupported(m)) return m; } catch {}
  }
  return '';
}

function supportedMimes() {
  return CANDIDATES.filter((m) => { try { return MediaRecorder.isTypeSupported(m); } catch { return false; } });
}

export function canExport() {
  return typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement.prototype.captureStream === 'function';
}

function safeName(s) {
  const def = tr('旅のムービー');
  return (String(s || def).replace(/[\\/:*?"<>|\n\r\t]+/g, '_').trim() || def).slice(0, 80);
}

function fmtSize(n) {
  if (n > 1e9) return (n / 1e9).toFixed(2) + ' GB';
  if (n > 1e6) return (n / 1e6).toFixed(1) + ' MB';
  return Math.max(1, Math.round(n / 1e3)) + ' KB';
}

/**
 * 書き出し実行。進捗モーダル → 完了モーダル（ダウンロード / アルバムに保存）
 * @returns {{cancel: Function}} 外部（クリーンアップ）からの中断用
 */
export function runExport({ player, vlog, tripId, track }) {
  if (!canExport()) {
    toast(tr('このブラウザは動画の書き出しに対応していません'));
    return null;
  }
  if (!player.total) { toast(tr('タイムラインが空です')); return null; }

  let cancelled = false, finished = false, recorder = null, dest = null, stream = null;

  // ---- 進捗モーダル ----
  const bar = h('div.vl-progress-bar');
  const pct = h('strong', '0%');
  const timeTxt = h('span.muted', `0:00 / ${fmtDuration(player.total)}`);
  const stage = h('p.muted', tr('準備中…'));
  const content = h('div.vl-export',
    h('div.vl-progress', bar),
    h('div.vl-export-meta', pct, timeTxt),
    stage,
    h('p.hint', tr('書き出しは実際の再生時間と同じだけかかります。完了までこのタブを表示したままお待ちください。')),
  );
  const prog = modal({
    title: tr('動画を書き出し中'),
    content,
    actions: [{ label: tr('キャンセル'), danger: true, onClick: () => { cancel(); } }],
    onClose: () => { if (!finished) cancel(); },
  });

  const restore = () => {
    player.onEnd = prevOnEnd;
    player.onTime = prevOnTime;
    if (dest) player.releaseAudioStream(dest);
    player.setMonitor(true);
    stream?.getTracks().forEach((tr) => tr.stop());
    track.recorder = null;
  };

  function cancel() {
    if (finished || cancelled) return;
    cancelled = true;
    player.pause();
    try { if (recorder && recorder.state !== 'inactive') recorder.stop(); } catch {}
    restore();
    prog.close();
    toast(tr('書き出しをキャンセルしました'));
  }

  const prevOnEnd = player.onEnd;
  const prevOnTime = player.onTime;

  (async () => {
    try {
      player.pause();
      player.ensureAudio();
      dest = player.createAudioStream();
      player.setMonitor(false);
      stage.textContent = tr('素材を読み込み中…');
      await player.ready();
      if (cancelled) return;
      await player.seek(0);
      if (cancelled) return;

      const vstream = player.canvas.captureStream(30);
      stream = new MediaStream([...vstream.getVideoTracks(), ...(dest ? dest.stream.getAudioTracks() : [])]);
      const [W, H] = [player.canvas.width, player.canvas.height];
      // isTypeSupported が true でもエンコーダが失敗する組み合わせがあるため、失敗時は次の候補で録り直す
      const queue = supportedMimes();
      if (!queue.length) queue.push('');

      player.onTime = (t) => {
        prevOnTime?.(t);
        const p = Math.min(1, t / player.total);
        bar.style.width = (p * 100).toFixed(1) + '%';
        pct.textContent = Math.floor(p * 100) + '%';
        timeTxt.textContent = `${fmtDuration(t)} / ${fmtDuration(player.total)}`;
      };
      player.onEnd = () => {
        prevOnEnd?.();
        stage.textContent = tr('ファイルを作成中…');
        // 最後のフレームを確実に含める
        setTimeout(() => { try { if (recorder && recorder.state !== 'inactive') recorder.stop(); } catch {} }, 350);
      };

      const startRec = async () => {
        const m = queue.shift();
        const opts = { videoBitsPerSecond: Math.round(W * H * 30 * 0.15), audioBitsPerSecond: 160000 };
        if (m) opts.mimeType = m;
        let rec;
        try { rec = new MediaRecorder(stream, opts); }
        catch { rec = new MediaRecorder(stream); }
        recorder = rec;
        track.recorder = rec;
        const chunks = [];
        let failed = false;
        rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
        rec.onerror = async (e) => {
          console.warn('MediaRecorder error', m, e.error || e);
          if (cancelled || finished || failed) return;
          failed = true;
          player.pause();
          try { if (rec.state !== 'inactive') rec.stop(); } catch {}
          if (queue.length && !chunks.length) {
            stage.textContent = tr('別の形式で再試行中…');
            await player.seek(0);
            if (!cancelled) startRec();
          } else { cancel(); toast(tr('書き出し中にエラーが発生しました'), 4000); }
        };
        rec.onstop = () => {
          if (cancelled || failed || rec !== recorder) return;
          finished = true;
          restore();
          prog.close();
          const type = (rec.mimeType || m || 'video/webm').split(';')[0];
          showResult(new Blob(chunks, { type }), type);
        };
        try { rec.start(1000); }
        catch (e) { rec.onerror({ error: e }); return; }
        stage.textContent = tr('録画中（{format}）', { format: (rec.mimeType || m || 'video/webm').split(';')[0] });
        // 1 フレーム目を描画してから再生開始
        await new Promise((r) => setTimeout(r, 150));
        if (cancelled || failed) return;
        player.play();
      };
      await startRec();
    } catch (e) {
      console.error(e);
      if (!cancelled) { cancel(); toast(tr('書き出しに失敗しました: {msg}', { msg: e.message }), 4000); }
    }
  })();

  function showResult(blob, type) {
    const ext = type.includes('mp4') ? 'mp4' : 'webm';
    const name = `${safeName(vlog.title)}.${ext}`;
    const url = URL.createObjectURL(blob);
    const video = h('video.vl-result-video', { src: url, controls: true, playsInline: true });
    const content = h('div.vl-result',
      video,
      h('div.vl-result-meta',
        h('span.chip.accent', ext.toUpperCase()),
        h('span.chip', fmtSize(blob.size)),
        h('span.chip', fmtDuration(player.total)),
        h('span.chip', `${player.canvas.width}×${player.canvas.height}`),
      ),
      ext === 'webm' ? h('p.hint', tr('このブラウザでは WebM 形式で書き出されます。iPhone などで再生できない場合は、変換アプリをご利用ください。')) : null,
    );
    let saving = false;
    modal({
      title: tr('書き出しが完了しました'),
      content,
      wide: true,
      onClose: () => { video.pause(); setTimeout(() => URL.revokeObjectURL(url), 1000); },
      actions: [
        {
          label: tr('アルバムに保存'), onClick: async () => {
            if (saving) return false;
            saving = true;
            try {
              await addMediaFiles(tripId, [new File([blob], name, { type, lastModified: Date.now() })], { duration: player.total, caption: vlog.title, tags: ['vlog'] });
              toast(tr('アルバムに保存しました'));
            } catch (e) { console.error(e); toast(tr('保存に失敗しました')); saving = false; }
            return false;
          },
        },
        {
          label: isNative() ? tr('保存・共有') : tr('ダウンロード'), primary: true, onClick: async () => {
            try { await saveOrShare(blob, name, { title: vlog.title }); } catch (e) { toast(e.message || tr('保存できませんでした')); }
            return false;
          },
        },
      ],
    });
  }

  return { cancel };
}

