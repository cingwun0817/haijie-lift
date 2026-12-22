// 404 頁（#195）：平台自己的中文頁面，沒登入也看得到，可以回首頁。
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import NotFound from "./not-found";

const html = () => renderToStaticMarkup(createElement(NotFound));

describe("404 頁", () => {
  it("顯示標題和說明", () => {
    expect(html()).toContain(">找不到頁面<");
    expect(html()).toContain(">網址可能有誤，或這個頁面已經不存在。<");
  });

  it("「回首頁」連到首頁", () => {
    expect(html()).toMatch(/<a [^>]*href="\/"[^>]*>(?:(?!<\/a>).)*回首頁/);
  });
});
