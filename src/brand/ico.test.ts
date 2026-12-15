import { describe, expect, it } from "vitest";
import { decodeIco, encodeIco, pngSize } from "./ico";

/** 只有 PNG 簽章加 IHDR 的假 PNG，夠讓編碼器讀到寬高；payload 用來辨認圖檔被放到哪裡。 */
function fakePng(width: number, height: number, payload: number[] = []): Buffer {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write("IHDR", 4, "ascii");
  ihdr.writeUInt32BE(width, 8);
  ihdr.writeUInt32BE(height, 12);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr, Buffer.from(payload)]);
}

describe("pngSize", () => {
  it("讀出 PNG 的寬高", () => {
    expect(pngSize(fakePng(180, 120))).toEqual({ width: 180, height: 120 });
  });

  it("不是 PNG 時丟錯", () => {
    expect(() => pngSize(Buffer.from("GIF89a-not-a-png-at-all-xxxxxxxx"))).toThrow(/PNG/);
  });
});

describe("encodeIco", () => {
  it("把兩張 PNG 包成 ICO：檔頭寫張數，目錄寫尺寸、大小和位移，圖檔原封不動接在目錄後面", () => {
    const small = fakePng(16, 16, [0xaa]);
    const large = fakePng(32, 32, [0xbb, 0xbc]);
    const ico = encodeIco([small, large]);

    // ICONDIR：reserved 0、type 1（icon）、2 張
    expect([...ico.subarray(0, 6)]).toEqual([0, 0, 1, 0, 2, 0]);
    // 第一筆 ICONDIRENTRY（從第 6 byte 起，16 bytes）
    expect(ico[6]).toBe(16); // 寬
    expect(ico[7]).toBe(16); // 高
    expect(ico.readUInt16LE(10)).toBe(1); // color planes
    expect(ico.readUInt16LE(12)).toBe(32); // bits per pixel
    expect(ico.readUInt32LE(14)).toBe(small.length);
    expect(ico.readUInt32LE(18)).toBe(6 + 16 * 2); // 圖檔從目錄之後開始
    // 第二筆
    expect(ico[22]).toBe(32);
    expect(ico.readUInt32LE(30)).toBe(large.length);
    expect(ico.readUInt32LE(34)).toBe(38 + small.length);

    expect(ico.subarray(38, 38 + small.length).equals(small)).toBe(true);
    expect(ico.subarray(38 + small.length).equals(large)).toBe(true);
  });

  it("256×256 的寬高在目錄裡寫成 0", () => {
    const ico = encodeIco([fakePng(256, 256)]);
    expect(ico[6]).toBe(0);
    expect(ico[7]).toBe(0);
  });

  it("超過 256 的尺寸放不進 ICO，丟錯", () => {
    expect(() => encodeIco([fakePng(512, 512)])).toThrow(/256/);
  });
});

describe("decodeIco", () => {
  it("依序取回 encodeIco 包進去的 PNG", () => {
    const small = fakePng(16, 16, [0xaa]);
    const large = fakePng(32, 32, [0xbb, 0xbc]);
    const images = decodeIco(encodeIco([small, large]));
    expect(images).toHaveLength(2);
    expect(images[0].equals(small)).toBe(true);
    expect(images[1].equals(large)).toBe(true);
  });

  it("不是 ICO 時丟錯", () => {
    expect(() => decodeIco(fakePng(16, 16))).toThrow(/ICO/);
  });
});
