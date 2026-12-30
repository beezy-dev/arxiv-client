import { inflateRawSync } from 'node:zlib';

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

const MAX_ENTRY_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 80 * 1024 * 1024;

function findEocdOffset(view: DataView, length: number): number {
  const minOffset = Math.max(0, length - 65557);
  for (let i = length - 22; i >= minOffset; i -= 1) {
    if (view.getUint32(i, true) === EOCD_SIGNATURE) {
      return i;
    }
  }
  return -1;
}

/**
 * Zero-dependency ZIP reader built on Node/Bun `node:zlib` for parsing EPUB archives.
 * Enforces per-entry and total decompressed size limits to guard against zip bombs.
 */
export function readZipEntries(input: Uint8Array): Map<string, Uint8Array> {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const eocdOffset = findEocdOffset(view, buf.byteLength);
  if (eocdOffset === -1) {
    throw new Error('Invalid ZIP archive: End-of-Central-Directory record not found.');
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (entryCount === 0xffff) {
    throw new Error('Invalid ZIP archive: ZIP64 archives are not supported.');
  }
  if (entryCount > 20000) {
    throw new Error('Invalid ZIP archive: entry count exceeds maximum allowed limit.');
  }
  if (entryCount > 0 && cdOffset >= buf.byteLength) {
    throw new Error('Invalid ZIP archive: Central Directory offset out of bounds.');
  }
  const entries = new Map<string, Uint8Array>();

  let pos = cdOffset;
  let totalDecompressed = 0;

  for (let i = 0; i < entryCount; i += 1) {
    if (pos + 46 > buf.byteLength || view.getUint32(pos, true) !== CD_SIGNATURE) {
      throw new Error('Invalid ZIP archive: malformed Central Directory header.');
    }

    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);

    const name = buf
      .subarray(pos + 46, pos + 46 + nameLen)
      .toString('utf8')
      .replace(/\\/g, '/');
    pos += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) {
      continue;
    }
    if (compressedSize > MAX_ENTRY_BYTES || uncompressedSize > MAX_ENTRY_BYTES) {
      throw new Error(`ZIP entry '${name}' exceeds maximum allowed size.`);
    }
    if (localOffset + 30 > buf.byteLength || view.getUint32(localOffset, true) !== LOCAL_SIGNATURE) {
      throw new Error(`Invalid ZIP archive: malformed Local File Header for '${name}'.`);
    }

    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataStart < localOffset + 30 || dataEnd > buf.byteLength) {
      throw new Error(`Invalid ZIP archive: truncated data for '${name}'.`);
    }

    const rawSlice = buf.subarray(dataStart, dataEnd);
    let data: Uint8Array;
    if (method === 0) {
      data = new Uint8Array(rawSlice);
    } else if (method === 8) {
      const inflated = inflateRawSync(rawSlice, { maxOutputLength: MAX_ENTRY_BYTES });
      data = new Uint8Array(inflated);
    } else {
      throw new Error(`Unsupported ZIP compression method (${method}) for '${name}'.`);
    }

    totalDecompressed += data.byteLength;
    if (totalDecompressed > MAX_TOTAL_BYTES) {
      throw new Error('ZIP archive exceeds maximum total decompressed size.');
    }

    entries.set(name, data);
  }

  return entries;
}
