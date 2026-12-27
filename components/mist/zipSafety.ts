/**
 * 前端零依赖 ZIP（.xlsx / .xlsm / .docx / .ods）目录预检，在进入 xlsx / docx-preview 主线程解压前拦截 ZIP 炸弹。
 * 核验 End of Central Directory (PK\x05\x06) 与 Central Directory File Headers (PK\x01\x02)：
 * - 条目总数上限（默认 2,000）
 * - 单条目解压上限（默认 25 MiB）
 * - 累计解压总字节上限（默认 40 MiB）
 * - 拒绝 ZIP64 哨兵值（0xFFFFFFFF / 0xFFFF）与越界偏移
 */

export const ZIP_DEFAULT_MAX_ENTRIES = 2_000;
export const ZIP_DEFAULT_MAX_ENTRY_BYTES = 25 * 1024 * 1024;
export const ZIP_DEFAULT_MAX_TOTAL_BYTES = 40 * 1024 * 1024;

export interface ZipSafetyLimits {
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}

export class ZipSafetyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipSafetyError';
  }
}

export function isZipMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 4
    && bytes[0] === 0x50
    && bytes[1] === 0x4b
    && (
      (bytes[2] === 0x03 && bytes[3] === 0x04)
      || (bytes[2] === 0x05 && bytes[3] === 0x06)
      || (bytes[2] === 0x07 && bytes[3] === 0x08)
    );
}

export function isOle2Magic(bytes: Uint8Array): boolean {
  return bytes.length >= 8
    && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0
    && bytes[4] === 0xa1 && bytes[5] === 0xb1 && bytes[6] === 0x1a && bytes[7] === 0xe1;
}

function findEocdOffset(bytes: Uint8Array): number {
  if (bytes.length < 22) return -1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // EOCD 位于末尾，最大注释长度 65535 + 22 字节
  const minOffset = Math.max(0, bytes.length - 65_557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      const commentLen = view.getUint16(i + 20, true);
      if (i + 22 + commentLen === bytes.length) {
        return i;
      }
    }
  }
  return -1;
}

/**
 * 校验 ZIP 容器元数据是否安全；若 bytes 不是 ZIP 魔数（且尾部也不含 ZIP EOCD，例如旧版 OLE2 .xls 或纯文本 .csv），静默放行。
 * 若头部缺失 ZIP 魔数但尾部存在 EOCD（前导垃圾字节绕过），直接拒绝；
 * 发现目录损坏、超条目数、ZIP64 巨型归档或累计解压字节超预算时抛出 Error。
 */
export function assertSafeZipContainer(bytes: Uint8Array, limits: ZipSafetyLimits = {}): void {
  if (!isZipMagic(bytes)) {
    if (!isOle2Magic(bytes) && findEocdOffset(bytes) >= 0) {
      throw new ZipSafetyError('文档压缩结构不完整，无法安全解析');
    }
    return;
  }
  const maxEntries = limits.maxEntries ?? ZIP_DEFAULT_MAX_ENTRIES;
  const maxEntryBytes = limits.maxEntryBytes ?? ZIP_DEFAULT_MAX_ENTRY_BYTES;
  const maxTotalBytes = limits.maxTotalBytes ?? ZIP_DEFAULT_MAX_TOTAL_BYTES;

  if (bytes.length < 22) {
    throw new ZipSafetyError('文档压缩结构不完整，无法安全解析');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = findEocdOffset(bytes);
  if (eocdOffset < 0) {
    throw new ZipSafetyError('文档压缩目录缺失或已损坏，无法安全解析');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ZipSafetyError('文档包含超大 ZIP64 结构，超出浏览器安全解析上限');
  }
  if (totalEntries > maxEntries) {
    throw new ZipSafetyError('文档内部条目过多，已阻止解析以防页面卡死');
  }
  if (cdOffset + cdSize > eocdOffset || cdOffset > bytes.length) {
    throw new ZipSafetyError('文档压缩目录偏移异常，已阻止解析');
  }

  let cursor = cdOffset;
  let totalUncompressed = 0;
  let parsed = 0;
  const cdEnd = cdOffset + cdSize;
  while (cursor < cdEnd && parsed < totalEntries) {
    if (cursor + 46 > cdEnd || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new ZipSafetyError('文档压缩目录项已损坏，已阻止解析');
    }
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      throw new ZipSafetyError('文档包含超大 ZIP64 条目，超出浏览器安全解析上限');
    }
    if (uncompressedSize > maxEntryBytes) {
      throw new ZipSafetyError('文档单条目解压体积过大，已阻止解析以防页面卡死');
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > maxTotalBytes) {
      throw new ZipSafetyError('文档解压后体积过大，已阻止解析以防页面卡死');
    }
    cursor += 46 + nameLen + extraLen + commentLen;
    parsed += 1;
  }
  if (parsed !== totalEntries) {
    throw new ZipSafetyError('文档压缩目录条目计数不一致，已阻止解析');
  }
}
