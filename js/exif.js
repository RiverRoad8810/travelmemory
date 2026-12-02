// JPEG の EXIF から撮影日時（DateTimeOriginal）を読む最小パーサー。
// 読めない/無い場合は null。時刻は端末のローカル時刻として解釈する。

const TAG_EXIF_IFD = 0x8769;
const TAG_DATETIME = 0x0132;
const TAG_DATETIME_ORIGINAL = 0x9003;

/** @param {Blob} file @returns {Promise<Date|null>} */
export async function readExifDate(file) {
  try {
    if (!/jpe?g/i.test(file.type) && !/\.jpe?g$/i.test(file.name || '')) return null;
    const buf = await file.slice(0, 256 * 1024).arrayBuffer();
    const v = new DataView(buf);
    if (v.getUint16(0) !== 0xffd8) return null;
    let p = 2;
    while (p + 4 < v.byteLength) {
      const marker = v.getUint16(p);
      const len = v.getUint16(p + 2);
      if (marker === 0xffe1 && v.getUint32(p + 4) === 0x45786966) return parseTiff(v, p + 10); // "Exif"
      if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) break; // 画像データに到達
      p += 2 + len;
    }
  } catch { /* 壊れたファイル等 */ }
  return null;
}

function parseTiff(v, start) {
  const le = v.getUint16(start) === 0x4949;
  const u16 = (o) => v.getUint16(start + o, le);
  const u32 = (o) => v.getUint32(start + o, le);
  const readIfd = (off) => {
    const tags = {};
    const n = u16(off);
    for (let i = 0; i < n; i++) {
      const e = off + 2 + i * 12;
      const tag = u16(e), type = u16(e + 2), count = u32(e + 4);
      if (type === 2) { // ASCII
        const at = count > 4 ? u32(e + 8) : e + 8;
        let s = '';
        for (let k = 0; k < count - 1; k++) s += String.fromCharCode(v.getUint8(start + at + k));
        tags[tag] = s;
      } else if (type === 4) tags[tag] = u32(e + 8);
    }
    return tags;
  };
  const ifd0 = readIfd(u32(4));
  let date = null;
  if (ifd0[TAG_EXIF_IFD]) date = readIfd(ifd0[TAG_EXIF_IFD])[TAG_DATETIME_ORIGINAL];
  return toDate(date || ifd0[TAG_DATETIME]);
}

function toDate(s) {
  const m = s && s.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
  if (!m || m[1] === '0000') return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  return isNaN(d) ? null : d;
}
