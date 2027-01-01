// shared/zip_reader.ts — ブラウザ標準 DecompressionStream を用いた純 JS ZIP パーサ

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_DIR_SIGNATURE = 0x02014b50;
const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const COMPRESSION_STORE = 0;
const COMPRESSION_DEFLATE = 8;
const MAX_EOCD_SEARCH = 65535 + 22;

export interface ZipEntry {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

/**
 * 外部依存ゼロで ZIP アーカイブ（Keynote .key 等）のエントリ一覧取得・展開を行うクラス
 */
export class ZipReader {
  bytes: Uint8Array;
  view: DataView;
  decoder: TextDecoder;
  entries: ZipEntry[];

  constructor(bytes: Uint8Array) {
    if (!(bytes instanceof Uint8Array)) {
      throw new TypeError("ZipReader requires a Uint8Array");
    }
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.decoder = new TextDecoder("utf-8", { fatal: false });
    this.entries = this.#parseCentralDirectory();
  }

  /**
   * 格納されているエントリ一覧を返す
   */
  listEntries(): ZipEntry[] {
    return this.entries.map((entry) => ({ ...entry }));
  }

  /**
   * 大文字小文字を無視してパスが一致するエントリを検索する
   */
  findEntry(targetPath: string): ZipEntry | null {
    const normalizedTarget = String(targetPath || "")
      .replace(/^\/+/, "")
      .toLowerCase();
    return (
      this.entries.find((e) => e.name.replace(/^\/+/, "").toLowerCase() === normalizedTarget) ||
      null
    );
  }

  /**
   * 指定エントリの展開済みバイト列を返す
   */
  async readEntry(targetPath: string): Promise<Uint8Array | null> {
    const entry = this.findEntry(targetPath);
    if (!entry) return null;
    return await this.extractEntry(entry);
  }

  /**
   * エントリ情報から実データを取り出し、必要なら deflate-raw 展開する
   */
  async extractEntry(entry: ZipEntry): Promise<Uint8Array> {
    const offset = entry.localHeaderOffset;
    if (offset + 30 > this.bytes.length) {
      throw new Error(`Invalid local header offset for ${entry.name}`);
    }
    const sig = this.view.getUint32(offset, true);
    if (sig !== LOCAL_HEADER_SIGNATURE) {
      throw new Error(`Invalid local file header signature for ${entry.name}`);
    }

    const nameLen = this.view.getUint16(offset + 26, true);
    const extraLen = this.view.getUint16(offset + 28, true);
    const dataStart = offset + 30 + nameLen + extraLen;
    const dataEnd = dataStart + entry.compressedSize;

    if (dataEnd > this.bytes.length) {
      throw new Error(`Truncated zip entry payload for ${entry.name}`);
    }

    const payload = this.bytes.subarray(dataStart, dataEnd);
    if (entry.compressionMethod === COMPRESSION_STORE) {
      return new Uint8Array(payload);
    }
    if (entry.compressionMethod === COMPRESSION_DEFLATE) {
      return await ZipReader.inflateRaw(payload);
    }
    throw new Error(
      `Unsupported ZIP compression method (${entry.compressionMethod}) for ${entry.name}`,
    );
  }

  /**
   * DecompressionStream("deflate-raw") による Raw Deflate 展開
   */
  static async inflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
    if (typeof DecompressionStream !== "function") {
      throw new Error("DecompressionStream is not supported in this environment");
    }
    const stream = new Blob([new Uint8Array(compressed)])
      .stream()
      .pipeThrough(new DecompressionStream("deflate-raw"));
    const buffer = await new Response(stream).arrayBuffer();
    return new Uint8Array(buffer);
  }

  #findEocdOffset(): number {
    const len = this.bytes.length;
    if (len < 22) {
      throw new Error("Input is too small to be a valid ZIP archive");
    }
    const minOffset = Math.max(0, len - MAX_EOCD_SEARCH);
    for (let i = len - 22; i >= minOffset; i--) {
      if (this.view.getUint32(i, true) === EOCD_SIGNATURE) {
        return i;
      }
    }
    throw new Error("ZIP End of Central Directory not found");
  }

  #parseCentralDirectory(): ZipEntry[] {
    const eocdOffset = this.#findEocdOffset();
    const totalEntries = this.view.getUint16(eocdOffset + 10, true);
    const cdSize = this.view.getUint32(eocdOffset + 12, true);
    const cdOffset = this.view.getUint32(eocdOffset + 16, true);

    if (cdOffset + cdSize > this.bytes.length) {
      throw new Error("ZIP Central Directory exceeds archive bounds");
    }

    const entries: ZipEntry[] = [];
    let cursor = cdOffset;
    for (let i = 0; i < totalEntries && cursor + 46 <= cdOffset + cdSize; i++) {
      const sig = this.view.getUint32(cursor, true);
      if (sig !== CENTRAL_DIR_SIGNATURE) {
        throw new Error(`Invalid Central Directory header at offset ${cursor}`);
      }

      const compressionMethod = this.view.getUint16(cursor + 10, true);
      const compressedSize = this.view.getUint32(cursor + 20, true);
      const uncompressedSize = this.view.getUint32(cursor + 24, true);
      const nameLen = this.view.getUint16(cursor + 28, true);
      const extraLen = this.view.getUint16(cursor + 30, true);
      const commentLen = this.view.getUint16(cursor + 32, true);
      const localHeaderOffset = this.view.getUint32(cursor + 42, true);

      const nameStart = cursor + 46;
      const nameEnd = nameStart + nameLen;
      if (nameEnd > this.bytes.length) {
        throw new Error("ZIP Central Directory entry filename out of bounds");
      }

      const name = this.decoder.decode(this.bytes.subarray(nameStart, nameEnd));
      entries.push({
        name,
        compressionMethod,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      });

      cursor = nameEnd + extraLen + commentLen;
    }

    return entries;
  }
}
