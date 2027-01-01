// shared/zip_writer.ts — 外部依存ゼロの純 JS ZIP 生成（UTF-8 ファイル名・Deflate 対応）

const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_DIR_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;
const COMPRESSION_STORE = 0;
const COMPRESSION_DEFLATE = 8;
const UTF8_FLAG = 0x0800;
const VERSION_NEEDED = 20;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export interface ZipWriterEntry {
  name: string;
  data?: Uint8Array | ArrayBuffer | ArrayLike<number>;
}

export interface ZipWriterOptions {
  compress?: boolean;
  now?: Date;
}

/**
 * 規格準拠の ZIP アーカイブを外部依存ゼロで生成するクラス
 */
export class ZipWriter {
  /**
   * CRC-32（IEEE 802.3 多項式 0xedb88320）を計算する
   */
  static crc32(bytes: Uint8Array): number {
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  /**
   * エントリ名を安全な相対パスに正規化する
   * パストラバーサル（..）・先頭スラッシュ・バックスラッシュ・制御文字を除去する
   */
  static sanitizeEntryName(name: string): string {
    const cleaned = [...String(name ?? "")]
      .filter((ch) => {
        const code = ch.codePointAt(0) ?? 0;
        return code > 0x1f && code !== 0x7f;
      })
      .join("")
      .replaceAll("\\", "/");
    const segments = cleaned
      .split("/")
      .filter((segment) => segment && segment !== "." && segment !== "..");
    return segments.join("/");
  }

  /**
   * 重複するエントリ名を「name (2).ext」形式で一意化する
   */
  static deduplicateName(name: string, usedSet: Set<string>): string {
    if (!usedSet.has(name)) {
      usedSet.add(name);
      return name;
    }
    const slashIndex = name.lastIndexOf("/");
    const dir = slashIndex >= 0 ? name.slice(0, slashIndex + 1) : "";
    const base = slashIndex >= 0 ? name.slice(slashIndex + 1) : name;
    const dotIndex = base.lastIndexOf(".");
    const stem = dotIndex > 0 ? base.slice(0, dotIndex) : base;
    const ext = dotIndex > 0 ? base.slice(dotIndex) : "";
    let counter = 2;
    let candidate = `${dir}${stem} (${counter})${ext}`;
    while (usedSet.has(candidate)) {
      counter++;
      candidate = `${dir}${stem} (${counter})${ext}`;
    }
    usedSet.add(candidate);
    return candidate;
  }

  /**
   * エントリ一覧から ZIP バイト列を生成する
   */
  static async build(
    entries: ZipWriterEntry[],
    options: ZipWriterOptions = {},
  ): Promise<Uint8Array> {
    const encoder = new TextEncoder();
    const usedNames = new Set<string>();
    const localParts: Uint8Array[] = [];
    const centralParts: Uint8Array[] = [];
    let offset = 0;
    const { dosTime, dosDate } = ZipWriter.#dosDateTime(options.now ?? new Date());
    const compress = options.compress !== false && typeof CompressionStream === "function";

    for (const entry of entries) {
      const sanitized = ZipWriter.sanitizeEntryName(entry.name) || "entry";
      const name = ZipWriter.deduplicateName(sanitized, usedNames);
      const nameBytes = encoder.encode(name);
      const rawData = entry.data;
      const data =
        rawData instanceof Uint8Array
          ? rawData
          : rawData instanceof ArrayBuffer
            ? new Uint8Array(rawData)
            : rawData
              ? new Uint8Array(rawData)
              : new Uint8Array(0);
      const crc = ZipWriter.crc32(data);

      let method = COMPRESSION_STORE;
      let payload = data;
      if (compress) {
        const deflated = await ZipWriter.#deflateRaw(data);
        if (deflated && deflated.length < data.length) {
          method = COMPRESSION_DEFLATE;
          payload = deflated;
        }
      }

      const localHeader = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(localHeader.buffer);
      lv.setUint32(0, LOCAL_HEADER_SIGNATURE, true);
      lv.setUint16(4, VERSION_NEEDED, true);
      lv.setUint16(6, UTF8_FLAG, true);
      lv.setUint16(8, method, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, payload.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      localHeader.set(nameBytes, 30);

      const centralHeader = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(centralHeader.buffer);
      cv.setUint32(0, CENTRAL_DIR_SIGNATURE, true);
      cv.setUint16(4, VERSION_NEEDED, true);
      cv.setUint16(6, VERSION_NEEDED, true);
      cv.setUint16(8, UTF8_FLAG, true);
      cv.setUint16(10, method, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, payload.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      centralHeader.set(nameBytes, 46);

      localParts.push(localHeader, payload);
      centralParts.push(centralHeader);
      offset += localHeader.length + payload.length;
    }

    const centralOffset = offset;
    const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, EOCD_SIGNATURE, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, centralParts.length, true);
    ev.setUint16(10, centralParts.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, centralOffset, true);
    ev.setUint16(20, 0, true);

    return ZipWriter.#concatBytes([...localParts, ...centralParts, eocd]);
  }

  /**
   * CompressionStream("deflate-raw") による Raw Deflate 圧縮（失敗時は null）
   */
  static async #deflateRaw(data: Uint8Array): Promise<Uint8Array | null> {
    try {
      const stream = new Blob([new Uint8Array(data)])
        .stream()
        .pipeThrough(new CompressionStream("deflate-raw"));
      const buffer = await new Response(stream).arrayBuffer();
      return new Uint8Array(buffer);
    } catch {
      return null;
    }
  }

  /**
   * Date を DOS 形式の時刻・日付に変換する
   */
  static #dosDateTime(date: Date): { dosTime: number; dosDate: number } {
    const year = Math.max(date.getFullYear(), 1980);
    const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    return { dosTime, dosDate };
  }

  /**
   * バイト列を連結する
   */
  static #concatBytes(chunks: Uint8Array[]): Uint8Array {
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const out = new Uint8Array(total);
    let cursor = 0;
    for (const chunk of chunks) {
      out.set(chunk, cursor);
      cursor += chunk.length;
    }
    return out;
  }
}
