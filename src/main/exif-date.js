const fs = require('node:fs/promises');

const HEAD_BYTES = 262144;

function parseDate(text) {
  const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(text);
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  if (year < 1990 || year > new Date().getFullYear() + 1 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(year, month - 1, day, hour, minute, second);
  return Number.isFinite(date.getTime()) ? date : null;
}

function reader(buf, littleEndian) {
  return {
    u16: offset => (littleEndian ? buf.readUInt16LE(offset) : buf.readUInt16BE(offset)),
    u32: offset => (littleEndian ? buf.readUInt32LE(offset) : buf.readUInt32BE(offset)),
  };
}

function readIfd(buf, tiff, offset, { u16, u32 }) {
  const entries = new Map();
  if (tiff + offset + 2 > buf.length) return entries;
  const count = u16(tiff + offset);
  for (let i = 0; i < count; i++) {
    const entry = tiff + offset + 2 + i * 12;
    if (entry + 12 > buf.length) break;
    entries.set(u16(entry), { type: u16(entry + 2), count: u32(entry + 4), valueAt: entry + 8 });
  }
  return entries;
}

function parseTiff(buf, tiff) {
  if (tiff + 8 > buf.length) return null;
  const order = buf.toString('latin1', tiff, tiff + 2);
  if (order !== 'II' && order !== 'MM') return null;
  const io = reader(buf, order === 'II');
  if (io.u16(tiff + 2) !== 42) return null;
  const textAt = (entries, tag) => {
    const entry = entries.get(tag);
    if (!entry || entry.type !== 2 || entry.count < 19) return null;
    const at = entry.count > 4 ? tiff + io.u32(entry.valueAt) : entry.valueAt;
    if (at + 19 > buf.length) return null;
    return parseDate(buf.toString('latin1', at, at + Math.min(entry.count, 32)));
  };
  const main = readIfd(buf, tiff, io.u32(tiff + 4), io);
  const pointer = main.get(0x8769);
  const exif = pointer && pointer.type === 4 ? readIfd(buf, tiff, io.u32(pointer.valueAt), io) : null;
  return (exif && (textAt(exif, 0x9003) || textAt(exif, 0x9004))) || textAt(main, 0x0132) || null;
}

function fromJpeg(buf) {
  if (buf[0] !== 0xFF || buf[1] !== 0xD8) return null;
  let position = 2;
  while (position + 4 <= buf.length) {
    if (buf[position] !== 0xFF) { position++; continue; }
    const marker = buf[position + 1];
    if (marker === 0xFF) { position++; continue; }
    if (marker === 0xD9 || marker === 0xDA) break;
    if ((marker >= 0xD0 && marker <= 0xD7) || marker === 0x01) { position += 2; continue; }
    const length = buf.readUInt16BE(position + 2);
    if (marker === 0xE1 && buf.toString('latin1', position + 4, position + 10) === 'Exif\0\0') {
      const date = parseTiff(buf, position + 10);
      if (date) return date;
    }
    position += 2 + length;
  }
  return null;
}

// Capture date from JPEG/TIFF EXIF (DateTimeOriginal, then DateTimeDigitized, then DateTime).
// Reads only the file head and never throws; returns null when absent or implausible.
async function readExifDate(file) {
  let handle;
  try {
    handle = await fs.open(file, 'r');
    const buffer = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const data = buffer.subarray(0, bytesRead);
    return fromJpeg(data) || parseTiff(data, 0);
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

const EXIF_EXTENSIONS = /\.(jpe?g|tiff?)$/i;

module.exports = { readExifDate, parseTiff, fromJpeg, EXIF_EXTENSIONS };
