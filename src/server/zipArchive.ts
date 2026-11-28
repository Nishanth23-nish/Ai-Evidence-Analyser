import fs from 'fs/promises';
import type { Writable } from 'stream';
import { promisify } from 'util';
import zlib from 'zlib';

const deflateRawAsync = promisify(zlib.deflateRaw);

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

function computeCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = date.getSeconds();

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | ((seconds >> 1) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

function normalizeEntryName(name: string): string {
  return name.replace(/\\/g, '/').replace(/^\/+/, '');
}

type PendingEntry =
  | { kind: 'buffer'; name: string; data: Buffer; mtime: Date }
  | { kind: 'file'; name: string; filePath: string };

interface WrittenCentralEntry {
  nameBuf: Buffer;
  method: number;
  dosTime: number;
  dosDate: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

async function writeChunk(stream: Writable, chunk: Buffer): Promise<void> {
  if (!stream.write(chunk)) {
    await new Promise<void>((resolve, reject) => {
      const onDrain = () => {
        cleanup();
        resolve();
      };
      const onError = (err: Error) => {
        cleanup();
        reject(err);
      };
      const cleanup = () => {
        stream.off('drain', onDrain);
        stream.off('error', onError);
      };
      stream.once('drain', onDrain);
      stream.once('error', onError);
    });
  }
}

export class ZipArchiveBuilder {
  private readonly entries: PendingEntry[] = [];
  private targetStream: Writable | null = null;
  private errorHandler: ((err: Error) => void) | null = null;

  on(event: 'error', handler: (err: Error) => void): this {
    if (event === 'error') {
      this.errorHandler = handler;
    }
    return this;
  }

  pipe(stream: Writable): this {
    this.targetStream = stream;
    return this;
  }

  append(data: Buffer, options: { name: string; date?: Date }): this {
    this.entries.push({
      kind: 'buffer',
      name: normalizeEntryName(options.name),
      data,
      mtime: options.date ?? new Date(),
    });
    return this;
  }

  file(filePath: string, options: { name: string }): this {
    this.entries.push({
      kind: 'file',
      name: normalizeEntryName(options.name),
      filePath,
    });
    return this;
  }

  async finalize(): Promise<void> {
    const stream = this.targetStream;
    if (!stream) {
      throw new Error('ZipArchiveBuilder must be piped to a writable stream before finalize().');
    }

    try {
      const centralEntries: WrittenCentralEntry[] = [];
      let offset = 0;

      for (const entry of this.entries) {
        let rawData: Buffer;
        let mtime: Date;

        if (entry.kind === 'buffer') {
          rawData = entry.data;
          mtime = entry.mtime;
        } else {
          const [fileBytes, stats] = await Promise.all([
            fs.readFile(entry.filePath),
            fs.stat(entry.filePath),
          ]);
          rawData = fileBytes;
          mtime = stats.mtime;
        }

        const nameBuf = Buffer.from(entry.name, 'utf8');
        const crc = computeCrc32(rawData);
        const deflated = await deflateRawAsync(rawData);
        const useDeflate = deflated.length < rawData.length;
        const payload = useDeflate ? deflated : rawData;
        const method = useDeflate ? 8 : 0;
        const { dosTime, dosDate } = toDosDateTime(mtime);

        const localHeader = Buffer.allocUnsafe(30);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4);
        localHeader.writeUInt16LE(0x0800, 6);
        localHeader.writeUInt16LE(method, 8);
        localHeader.writeUInt16LE(dosTime, 10);
        localHeader.writeUInt16LE(dosDate, 12);
        localHeader.writeUInt32LE(crc, 14);
        localHeader.writeUInt32LE(payload.length, 18);
        localHeader.writeUInt32LE(rawData.length, 22);
        localHeader.writeUInt16LE(nameBuf.length, 26);
        localHeader.writeUInt16LE(0, 28);

        const localHeaderOffset = offset;
        await writeChunk(stream, localHeader);
        await writeChunk(stream, nameBuf);
        if (payload.length > 0) {
          await writeChunk(stream, payload);
        }
        offset += 30 + nameBuf.length + payload.length;

        centralEntries.push({
          nameBuf,
          method,
          dosTime,
          dosDate,
          crc,
          compressedSize: payload.length,
          uncompressedSize: rawData.length,
          localHeaderOffset,
        });
      }

      const centralDirOffset = offset;
      for (const entry of centralEntries) {
        const cdHeader = Buffer.allocUnsafe(46);
        cdHeader.writeUInt32LE(0x02014b50, 0);
        cdHeader.writeUInt16LE(20, 4);
        cdHeader.writeUInt16LE(20, 6);
        cdHeader.writeUInt16LE(0x0800, 8);
        cdHeader.writeUInt16LE(entry.method, 10);
        cdHeader.writeUInt16LE(entry.dosTime, 12);
        cdHeader.writeUInt16LE(entry.dosDate, 14);
        cdHeader.writeUInt32LE(entry.crc, 16);
        cdHeader.writeUInt32LE(entry.compressedSize, 20);
        cdHeader.writeUInt32LE(entry.uncompressedSize, 24);
        cdHeader.writeUInt16LE(entry.nameBuf.length, 28);
        cdHeader.writeUInt16LE(0, 30);
        cdHeader.writeUInt16LE(0, 32);
        cdHeader.writeUInt16LE(0, 34);
        cdHeader.writeUInt16LE(0, 36);
        cdHeader.writeUInt32LE(0, 38);
        cdHeader.writeUInt32LE(entry.localHeaderOffset, 42);

        await writeChunk(stream, cdHeader);
        await writeChunk(stream, entry.nameBuf);
        offset += 46 + entry.nameBuf.length;
      }

      const centralDirSize = offset - centralDirOffset;
      const eocd = Buffer.allocUnsafe(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(0, 4);
      eocd.writeUInt16LE(0, 6);
      eocd.writeUInt16LE(centralEntries.length, 8);
      eocd.writeUInt16LE(centralEntries.length, 10);
      eocd.writeUInt32LE(centralDirSize, 12);
      eocd.writeUInt32LE(centralDirOffset, 16);
      eocd.writeUInt16LE(0, 20);

      await writeChunk(stream, eocd);
      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => {
          stream.off('finish', onFinish);
          reject(err);
        };
        const onFinish = () => {
          stream.off('error', onError);
          resolve();
        };
        stream.once('error', onError);
        stream.once('finish', onFinish);
        stream.end();
      });
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.errorHandler?.(error);
      throw error;
    }
  }
}
