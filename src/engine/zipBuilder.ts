/**
 * Lightweight zero-dependency client-side ZIP archive builder (Store method 0,
 * IEEE 802.3 CRC-32, UTF-8 filename flag 0x0800).
 * Ideal for packing already-compressed PNG/JPEG page exports without external bloat.
 */

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
  lastModified?: Date;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/**
 * Compute standard IEEE 802.3 CRC-32 checksum as an unsigned 32-bit integer.
 */
export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);

  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

/**
 * Build a standard ZIP archive containing all entries with UTF-8 filenames and CRC-32.
 */
export function buildZipArchive(entries: ZipEntryInput[]): Uint8Array {
  const encoder = new TextEncoder();

  interface PreparedEntry {
    nameBytes: Uint8Array;
    data: Uint8Array;
    crc: number;
    dosTime: number;
    dosDate: number;
    localHeaderOffset: number;
  }

  const prepared: PreparedEntry[] = [];
  let offset = 0;

  for (const entry of entries) {
    const cleanName = entry.name.replace(/^\/+/, '');
    const nameBytes = encoder.encode(cleanName);
    const { dosTime, dosDate } = toDosTimeDate(entry.lastModified ?? new Date());
    const crc = crc32(entry.data);
    prepared.push({
      nameBytes,
      data: entry.data,
      crc,
      dosTime,
      dosDate,
      localHeaderOffset: offset,
    });
    offset += 30 + nameBytes.length + entry.data.length;
  }

  const centralDirOffset = offset;
  let centralDirSize = 0;
  for (const p of prepared) {
    centralDirSize += 46 + p.nameBytes.length;
  }

  const totalSize = centralDirOffset + centralDirSize + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  // 1. Write Local File Headers + raw file data
  let cursor = 0;
  for (const p of prepared) {
    view.setUint32(cursor, 0x04034b50, true); // Local file header signature
    view.setUint16(cursor + 4, 20, true); // Version needed to extract (2.0)
    view.setUint16(cursor + 6, 0x0800, true); // General purpose bit flag (UTF-8)
    view.setUint16(cursor + 8, 0, true); // Compression method: 0 (store)
    view.setUint16(cursor + 10, p.dosTime, true);
    view.setUint16(cursor + 12, p.dosDate, true);
    view.setUint32(cursor + 14, p.crc, true);
    view.setUint32(cursor + 18, p.data.length, true); // Compressed size
    view.setUint32(cursor + 22, p.data.length, true); // Uncompressed size
    view.setUint16(cursor + 26, p.nameBytes.length, true);
    view.setUint16(cursor + 28, 0, true); // Extra field length
    cursor += 30;

    out.set(p.nameBytes, cursor);
    cursor += p.nameBytes.length;

    out.set(p.data, cursor);
    cursor += p.data.length;
  }

  // 2. Write Central Directory File Headers
  for (const p of prepared) {
    view.setUint32(cursor, 0x02014b50, true); // Central file header signature
    view.setUint16(cursor + 4, 20, true); // Version made by
    view.setUint16(cursor + 6, 20, true); // Version needed to extract
    view.setUint16(cursor + 8, 0x0800, true); // UTF-8 flag
    view.setUint16(cursor + 10, 0, true); // Store method
    view.setUint16(cursor + 12, p.dosTime, true);
    view.setUint16(cursor + 14, p.dosDate, true);
    view.setUint32(cursor + 16, p.crc, true);
    view.setUint32(cursor + 20, p.data.length, true);
    view.setUint32(cursor + 24, p.data.length, true);
    view.setUint16(cursor + 28, p.nameBytes.length, true);
    view.setUint16(cursor + 30, 0, true); // Extra field length
    view.setUint16(cursor + 32, 0, true); // File comment length
    view.setUint16(cursor + 34, 0, true); // Disk number start
    view.setUint16(cursor + 36, 0, true); // Internal file attributes
    view.setUint32(cursor + 38, 0, true); // External file attributes
    view.setUint32(cursor + 42, p.localHeaderOffset, true);
    cursor += 46;

    out.set(p.nameBytes, cursor);
    cursor += p.nameBytes.length;
  }

  // 3. Write End of Central Directory Record (EOCD)
  view.setUint32(cursor, 0x06054b50, true); // EOCD signature
  view.setUint16(cursor + 4, 0, true); // Number of this disk
  view.setUint16(cursor + 6, 0, true); // Disk where central directory starts
  view.setUint16(cursor + 8, prepared.length, true); // Entries on this disk
  view.setUint16(cursor + 10, prepared.length, true); // Total entries
  view.setUint32(cursor + 12, centralDirSize, true);
  view.setUint32(cursor + 16, centralDirOffset, true);
  view.setUint16(cursor + 20, 0, true); // Comment length

  return out;
}
