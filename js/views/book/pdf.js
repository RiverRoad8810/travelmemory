// 旅アルバム: 小さな PDF 書き出し（ライブラリなし）
// 1 ページ = 1 枚の JPEG（/DCTDecode でそのまま埋め込む）を全面に描く。
// 大きな文字列を作らず、Uint8Array の部品を Blob にまとめる。

import { t, locale } from '../../i18n.js';

const enc = new TextEncoder();

/** JPEG の SOF マーカーから幅・高さ・色成分数を読む */
export function jpegInfo(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error(t('JPEG ではありません'));
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) { i++; continue; }
    const marker = bytes[i + 1];
    if (marker === 0xff) { i++; continue; } // 詰め物
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    const isSOF = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSOF) {
      return {
        height: (bytes[i + 5] << 8) | bytes[i + 6],
        width: (bytes[i + 7] << 8) | bytes[i + 8],
        components: bytes[i + 9],
      };
    }
    if (marker === 0xda) break; // 画像データの開始より前に SOF があるはず
    i += 2 + len;
  }
  throw new Error(t('JPEG の大きさを読み取れませんでした'));
}

/** PDF の文字列（日本語可）: UTF-16BE の 16 進表記 */
function pdfText(s) {
  let hex = 'FEFF';
  for (const ch of String(s)) {
    const cp = ch.codePointAt(0);
    if (cp > 0xffff) {
      const v = cp - 0x10000;
      hex += (0xd800 + (v >> 10)).toString(16).padStart(4, '0') + (0xdc00 + (v & 0x3ff)).toString(16).padStart(4, '0');
    } else hex += cp.toString(16).padStart(4, '0');
  }
  return `<${hex.toUpperCase()}>`;
}
function pdfDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `(D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())})`;
}
const num = (n) => (Math.round(n * 100) / 100).toString();

/**
 * JPEG 群から PDF を作る。
 * @param {Blob[]} jpegBlobs
 * @param {{ widthPt?: number, heightPt?: number, title?: string, onProgress?: (done, total) => void }} opts
 * @returns {Promise<Blob>} application/pdf
 */
export async function makePdf(jpegBlobs, { widthPt = 576, heightPt = 720, title = '', onProgress } = {}) {
  const parts = [];
  let offset = 0;
  const offsets = []; // offsets[objNum] = バイト位置
  const push = (chunk) => {
    const u = typeof chunk === 'string' ? enc.encode(chunk) : chunk;
    parts.push(u); offset += u.length;
  };
  const begin = (n) => { offsets[n] = offset; push(`${n} 0 obj\n`); };

  const n = jpegBlobs.length;
  // 番号: 1 Catalog, 2 Pages, 3 Info, 以降ページごとに Page / Contents / Image
  const pageObj = (i) => 4 + i * 3;
  const totalObjs = 3 + n * 3;

  push('%PDF-1.4\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // バイナリを含む印

  begin(1); push(`<< /Type /Catalog /Pages 2 0 R /Lang (${locale}) >>\nendobj\n`);
  begin(2);
  push(`<< /Type /Pages /Count ${n} /Kids [${Array.from({ length: n }, (_, i) => `${pageObj(i)} 0 R`).join(' ')}] >>\nendobj\n`);
  begin(3);
  push(`<< /Title ${pdfText(title || t('旅アルバム'))} /Producer ${pdfText('TravelMemory')} /CreationDate ${pdfDate()} >>\nendobj\n`);

  for (let i = 0; i < n; i++) {
    const bytes = new Uint8Array(await jpegBlobs[i].arrayBuffer());
    const { width, height, components } = jpegInfo(bytes);
    const cs = components === 1 ? '/DeviceGray' : components === 4 ? '/DeviceCMYK' : '/DeviceRGB';
    const p = pageObj(i), c = p + 1, im = p + 2;
    const content = `q\n${num(widthPt)} 0 0 ${num(heightPt)} 0 0 cm\n/Im0 Do\nQ\n`;
    const contentBytes = enc.encode(content);

    begin(p);
    push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(widthPt)} ${num(heightPt)}] /Resources << /XObject << /Im0 ${im} 0 R >> /ProcSet [/PDF /ImageC] >> /Contents ${c} 0 R >>\nendobj\n`);
    begin(c);
    push(`<< /Length ${contentBytes.length} >>\nstream\n`); push(contentBytes); push('\nendstream\nendobj\n');
    begin(im);
    push(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace ${cs} /BitsPerComponent 8 /Filter /DCTDecode${components === 4 ? ' /Decode [1 0 1 0 1 0 1 0]' : ''} /Length ${bytes.length} >>\nstream\n`);
    push(bytes); push('\nendstream\nendobj\n');
    onProgress?.(i + 1, n);
  }

  const xref = offset;
  let table = `xref\n0 ${totalObjs + 1}\n0000000000 65535 f \n`;
  for (let k = 1; k <= totalObjs; k++) table += `${String(offsets[k]).padStart(10, '0')} 00000 n \n`;
  push(table);
  push(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}
