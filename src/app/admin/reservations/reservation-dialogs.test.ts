// 管理對話框和完成畫面實際畫出來的內容（#171）：操作前的 LINE 通知說明、最近一次的通知、處理後固定顯示的結果。
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { manageModalProps, ManageReservation, Segments, type ManagedReservation } from "./reservation-dialogs";

// Server Action 會連到資料庫；這裡只看畫面，不執行操作
vi.mock("./actions", () => ({}));

const reservation: ManagedReservation = {
  id: 1,
  date: "2026-12-24",
  endDate: "2026-12-26",
  activeFrom: "2026-12-24",
  activeTo: "2026-12-26",
  liftId: 3,
  liftLabel: "北廠 3（三號車）",
  userId: 7,
  userName: "王小明",
  note: "",
  lineNotification: null,
  reassignment: null,
};
const noop = () => {};

const dialog = (patch: Partial<ManagedReservation> = {}, viewerUserId: number | null = null) =>
  renderToStaticMarkup(
    createElement(ManageReservation, { reservation: { ...reservation, ...patch }, today: "2026-12-21", viewerUserId, onLockChange: noop, onClose: noop, onDone: noop }),
  );

describe("管理對話框", () => {
  it("改派按鈕旁寫明會發送 LINE 通知給預約人", () => {
    expect(dialog()).toContain("會發送 LINE 通知給王小明");
  });

  it("處理自己的預約時，改派按鈕旁一樣寫明會發送 LINE 通知給自己（#190）", () => {
    const html = dialog({ userName: "陳經理" }, 7);

    expect(html).toContain("會發送 LINE 通知給陳經理");
    expect(html).not.toContain("不會發送");
  });

  it("有紀錄時多一列「LINE 通知」，發送失敗用紅字；沒有紀錄時沒有這一列", () => {
    const html = dialog({ lineNotification: { text: "改派的 LINE 通知發送失敗 12/21 14:30", failed: true } });

    expect(html).toMatch(/>LINE 通知<\/span>/);
    expect(html).toMatch(/ant-typography-danger[^>]*>改派的 LINE 通知發送失敗 12\/21 14:30</);
    expect(dialog()).not.toMatch(/>LINE 通知<\/span>/);
  });

  it("改派過的預約，自走車資訊寫出改派狀況，每一行都有，點了可以展開（#176）", () => {
    const lines = ["已改派 2 次，原為 北廠 1", "12/28（一）–12/29（二）已改派到 南廠 5"];
    const html = dialog({ reassignment: { lines, steps: [] } });

    expect(html).toMatch(/北廠 3（三號車）.*<button[^>]*aria-expanded="false"[^>]*><span>已改派 2 次，原為 北廠 1<\/span><span>12\/28（一）–12\/29（二）已改派到 南廠 5<\/span><\/button>.*預約人/);
  });

  it("沒有改派過的預約，不顯示改派的文字或空的按鈕（#176）", () => {
    const html = dialog();

    expect(html).toContain(">北廠 3（三號車）</span>");
    expect(html).not.toContain("已改派");
  });
});

describe("完成畫面", () => {
  it("處理中和完成畫面不能用叉叉、Esc 或點旁邊關掉；還沒處理時可以", () => {
    expect(manageModalProps(true)).toEqual({ closable: false, keyboard: false, mask: { closable: false } });
    expect(manageModalProps(false)).toEqual({});
  });

  it("整段取消、沒有剩下有效的日子時，照樣顯示 LINE 通知的結果", () => {
    const html = renderToStaticMarkup(createElement(Segments, { today: "2026-12-20", segments: [], notification: { type: "error", text: "LINE 通知發送失敗，請另外聯絡王小明" }, onDone: noop }));

    expect(html).toContain("這段預約已經沒有有效的日子。");
    expect(html).toContain("LINE 通知發送失敗，請另外聯絡王小明");
  });

  it("補登不發通知，不顯示 LINE 通知的結果", () => {
    expect(renderToStaticMarkup(createElement(Segments, { today: "2026-12-20", heading: "補好的這段：", segments: [], onDone: noop }))).not.toContain("LINE 通知");
  });
});
