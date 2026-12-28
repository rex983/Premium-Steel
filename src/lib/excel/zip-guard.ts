// Zip-bomb guard for uploaded workbooks. An .xlsx is a zip: a few MB on the
// wire can declare gigabytes once inflated, and the parser inflates every
// sheet in memory. This reads the zip's central directory (no inflating) and
// refuses a file whose declared contents are too large or too numerous.
// Real pricing workbooks are tens of MB inflated, with well under 100 parts.

const MAX_INFLATED_BYTES = 200 * 1024 * 1024;
const MAX_ENTRIES = 2000;

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;

/** True when the bytes start like a zip container (.xlsx). */
export function isZip(buf: Uint8Array): boolean {
  return buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

/** Throws when a zip's declared contents are too large to parse safely. */
export function assertZipIsSane(buf: Uint8Array): void {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  // End-of-central-directory record: within the last 64 KB + 22 bytes.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Not a valid .xlsx file");

  const entries = view.getUint16(eocd + 10, true);
  const dirOffset = view.getUint32(eocd + 16, true);
  // 0xFFFF / 0xFFFFFFFF mean zip64: no pricing workbook is that large.
  if (entries === 0xffff || dirOffset === 0xffffffff) throw new Error("Spreadsheet is too large");
  if (entries > MAX_ENTRIES) throw new Error("Spreadsheet has too many parts");

  let total = 0;
  let p = dirOffset;
  for (let n = 0; n < entries; n++) {
    if (p + 46 > buf.length || view.getUint32(p, true) !== CENTRAL_SIG) {
      throw new Error("Not a valid .xlsx file");
    }
    const inflated = view.getUint32(p + 24, true);
    if (inflated === 0xffffffff) throw new Error("Spreadsheet is too large");
    total += inflated;
    if (total > MAX_INFLATED_BYTES) throw new Error("Spreadsheet is too large once unpacked");
    p += 46 + view.getUint16(p + 28, true) + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
  }
}
