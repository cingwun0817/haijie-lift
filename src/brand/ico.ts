// 把幾張 PNG 包成一個 .ico（Vista 以後的瀏覽器和 Windows 都認得內嵌 PNG 的 ICO）。
// 給 scripts/brand-icons.ts 產生 src/app/favicon.ico 用，不需要額外的套件。

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ICONDIR_SIZE = 6;
const ICONDIRENTRY_SIZE = 16;

/** 讀 PNG 的 IHDR 取得寬高。 */
export function pngSize(png: Buffer): { width: number; height: number } {
  if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE) || png.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error("不是 PNG 檔");
  }
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

/** 依傳入順序把 PNG 放進 ICO；每張最大 256×256。 */
export function encodeIco(pngs: Buffer[]): Buffer {
  const header = Buffer.alloc(ICONDIR_SIZE);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type：icon
  header.writeUInt16LE(pngs.length, 4);

  let offset = ICONDIR_SIZE + ICONDIRENTRY_SIZE * pngs.length;
  const entries = pngs.map((png) => {
    const { width, height } = pngSize(png);
    if (width > 256 || height > 256) throw new Error(`ICO 每張最大 256×256，收到 ${width}×${height}`);
    const entry = Buffer.alloc(ICONDIRENTRY_SIZE);
    entry.writeUInt8(width === 256 ? 0 : width, 0);
    entry.writeUInt8(height === 256 ? 0 : height, 1);
    entry.writeUInt8(0, 2); // 調色盤色數：不用調色盤
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    return entry;
  });

  return Buffer.concat([header, ...entries, ...pngs]);
}

/** 讀出 ICO 裡依序內嵌的圖檔（只支援內嵌 PNG 的 ICO，也就是 encodeIco 產生的格式）。 */
export function decodeIco(ico: Buffer): Buffer[] {
  if (ico.length < ICONDIR_SIZE || ico.readUInt16LE(0) !== 0 || ico.readUInt16LE(2) !== 1) throw new Error("不是 ICO 檔");
  return Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
    const entry = ICONDIR_SIZE + ICONDIRENTRY_SIZE * i;
    const offset = ico.readUInt32LE(entry + 12);
    return ico.subarray(offset, offset + ico.readUInt32LE(entry + 8));
  });
}
