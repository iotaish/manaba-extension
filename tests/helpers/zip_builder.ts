// tests/helpers/zip_builder.ts — テスト用の正規 ZIP (Stored / Deflate / Data Descriptor) 生成ヘルパー

export interface TestZipEntry {
  name: string;
  data: Uint8Array;
  deflate?: boolean;
  dataDescriptor?: boolean;
}

/**
 * テスト用に最小限かつ規格準拠の ZIP アーカイブを組み立てる
 */
export async function buildTestZip(entries: TestZipEntry[]): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const raw = entry.data;
    const deflate = Boolean(entry.deflate);
    const useDescriptor = Boolean(entry.dataDescriptor);
    const method = deflate ? 8 : 0;
    const payload = deflate ? await deflateRaw(raw) : raw;
    const flags = useDescriptor ? 0x0008 : 0x0000;

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, useDescriptor ? 0 : payload.length, true);
    lv.setUint32(22, useDescriptor ? 0 : raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    localHeader.set(nameBytes, 30);

    const descriptor = useDescriptor ? new Uint8Array(16) : new Uint8Array(0);
    if (useDescriptor) {
      const dv = new DataView(descriptor.buffer);
      dv.setUint32(0, 0x08074b50, true);
      dv.setUint32(8, payload.length, true);
      dv.setUint32(12, raw.length, true);
    }

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    localParts.push(localHeader, payload, descriptor);
    centralParts.push(centralHeader);
    offset += localHeader.length + payload.length + descriptor.length;
  }

  const cdOffset = offset;
  const cdSize = centralParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdOffset, true);

  return concatBytes([...localParts, ...centralParts, eocd]);
}

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([new Uint8Array(bytes)])
    .stream()
    .pipeThrough(new CompressionStream("deflate-raw"));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  return out;
}
