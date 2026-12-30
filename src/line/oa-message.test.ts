// 從平台開啟官方帳號聊天室的連結（#228）：編碼、從加好友連結取得官方帳號 ID、哪些裝置能開啟。
import { describe, expect, it } from "vitest";
import { formatReservationText } from "@/reservation/reservation-text";
import { oaMessageUrl, officialAccountId, opensLineApp } from "./oa-message";

describe("從加好友連結取得官方帳號 ID", () => {
  it.each([
    ["LINE 後台給的連結", "https://line.me/R/ti/p/@123abcde"],
    ["@ 已經編碼", "https://line.me/R/ti/p/%40123abcde"],
    ["前後有空白、結尾有斜線和參數", " https://line.me/R/ti/p/@123abcde/?from=page "],
    ["沒有 /R", "https://line.me/ti/p/@123abcde"],
  ])("取得出 ID：%s", (_, url) => {
    expect(officialAccountId(url)).toBe("@123abcde");
  });

  it.each([
    ["沒有設定", undefined],
    ["空的", ""],
    ["只有空白", "  "],
    ["不是網址", "@123abcde"],
    ["短網址", "https://lin.ee/AbCdEfg"],
    ["別的網站", "https://example.com/R/ti/p/@123abcde"],
    ["沒有 ID", "https://line.me/R/ti/p/"],
    ["ID 只有 @", "https://line.me/R/ti/p/@"],
    ["個人帳號的連結", "https://line.me/ti/p/~someone"],
    ["編碼壞掉", "https://line.me/R/ti/p/%E0%A4%A"],
  ])("取不出 ID 時是 null：%s", (_, url) => {
    expect(officialAccountId(url)).toBeNull();
  });
});

describe("開啟聊天室並填好文字的連結", () => {
  it("ID 和文字都做百分比編碼", () => {
    const text = formatReservationText({ siteName: "北部廠區", serialNumber: "19827" }, { from: "2026-12-22", to: "2026-12-24" });

    expect(oaMessageUrl("@123abcde", text)).toBe(
      "https://line.me/R/oaMessage/%40123abcde/?" +
        "%E9%A0%90%E7%B4%84%E8%87%AA%E8%B5%B0%E8%BB%8A%20%E5%8C%97%E9%83%A8%E5%BB%A0%E5%8D%80%2019827%20" +
        "2026%2F12%2F22%E2%80%932026%2F12%2F24",
    );
  });

  it("廠區或出廠序號含有網址的特殊字元時，解碼後還是原本的文字", () => {
    const text = formatReservationText({ siteName: "A&B 廠 #1?", serialNumber: "50%+C" }, { from: "2026-12-22", to: "2026-12-22" });
    const query = oaMessageUrl("@123abcde", text).split("/?")[1];

    expect(query).not.toMatch(/[&#?+ ]/);
    expect(decodeURIComponent(query)).toBe(text);
  });
});

describe("能不能用連結開啟 LINE", () => {
  it.each([
    ["iPhone 的 LINE 內建瀏覽器", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.19.0", 5, true],
    ["Android 的 LINE 內建瀏覽器", "Mozilla/5.0 (Linux; Android 15; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 Line/14.19.0", 5, true],
    ["iPad 的 Safari 自稱是 Mac", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", 5, true],
    ["Mac 電腦", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", 0, false],
    ["有觸控螢幕的 Windows 電腦", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", 10, false],
  ])("%s", (_, userAgent, maxTouchPoints, expected) => {
    expect(opensLineApp({ userAgent, maxTouchPoints })).toBe(expected);
  });
});
