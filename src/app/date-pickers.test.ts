import dayjs from "dayjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DateRangePicker, SingleDatePicker } from "./date-pickers";
import styles from "./date-pickers.module.css";

/** 選擇器最外層的 class */
function rootClasses(html: string): string[] {
  return (/class="([^"]*\bant-picker\b[^"]*)"/.exec(html)?.[1] ?? "").split(" ");
}

describe("共用的日期選擇器（#166）", () => {
  it("日期範圍選擇器套用手機字級的 class，保留頁面自己的 class 和兩端的日期", () => {
    const html = renderToStaticMarkup(
      createElement(DateRangePicker, {
        className: "page-range",
        format: "YYYY/MM/DD",
        value: [dayjs("2026-12-28"), dayjs("2027-01-05")],
      }),
    );
    expect(rootClasses(html)).toEqual(expect.arrayContaining(["ant-picker-range", styles.field, "page-range"]));
    expect(html).toContain('value="2026/12/28"');
    expect(html).toContain('value="2027/01/05"');
  });

  it("日期範圍選擇器可以只填一端", () => {
    const html = renderToStaticMarkup(
      createElement(DateRangePicker, { allowEmpty: [true, true], value: [dayjs("2026-12-28"), null], placeholder: ["不限", "不限"] }),
    );
    expect(html.match(/value="2026-12-28"/g)).toHaveLength(1);
  });

  it("單日和月份選擇器套用手機字級的 class", () => {
    const day = renderToStaticMarkup(createElement(SingleDatePicker, { value: dayjs("2026-12-21"), format: "YYYY/MM/DD" }));
    const month = renderToStaticMarkup(
      createElement(SingleDatePicker, { picker: "month", value: dayjs("2026-12-01"), format: "YYYY 年 M 月" }),
    );
    expect(rootClasses(day)).toContain(styles.field);
    expect(day).toContain('value="2026/12/21"');
    expect(rootClasses(month)).toContain(styles.field);
    expect(month).toContain('value="2026 年 12 月"');
  });
});
