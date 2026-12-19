import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { allPassed, buildRunScript, formatReport, judge, parseRunOutput, parseVerification, type Verification } from "./verification";

/** 用 bash 實際跑組出來的腳本；指令結束碼不是 0 也照樣拿到輸出 */
function run(verification: Verification) {
  const nonce = "test";
  let output: string;
  try {
    output = execFileSync("bash", ["-c", buildRunScript(verification, nonce)], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (err) {
    output = String((err as { stdout?: string }).stdout ?? "");
  }
  return judge(verification, parseRunOutput(output, verification.checks.length, nonce));
}

const body = [
  "## 驗收方式",
  "",
  "```sh setup",
  "GREETING=hello",
  "```",
  "",
  "## 驗收條件對照",
  "",
  "| # | 驗收條件 | 指令 | 預期結果 |",
  "|---|---|---|---|",
  "| 1 | 打招呼 | `echo $GREETING` | `hello` |",
  "| 2a | 管線 | `printf 'a\\nb\\n' \\| wc -l \\| tr -d ' '` | `2` |",
  "| 2b | 畫面 | 讀程式：`src/app/page.tsx` 的表單 | 送出失敗時保留填的內容 |",
  "",
  "## 單元測試",
  "",
  "| 檔案 | 測試數 |",
  "|---|---|",
  "| src/a.test.ts | 3 |",
].join("\n");

describe("從 PR 說明取出驗收內容", () => {
  it("取出 sh setup 區塊和驗收表格的每一列；\\| 還原成 |；第 3、4 欄不是「指令」「預期結果」的表格不取", () => {
    expect(parseVerification(body)).toEqual({
      setup: "GREETING=hello\n",
      checks: [
        { id: "1", title: "打招呼", kind: "run", command: "echo $GREETING", expected: "hello" },
        { id: "2a", title: "管線", kind: "run", command: "printf 'a\\nb\\n' | wc -l | tr -d ' '", expected: "2" },
        { id: "2b", title: "畫面", kind: "read", note: "`src/app/page.tsx` 的表單" },
      ],
    });
  });

  it("一般的 sh 區塊不是前置步驟；沒有 sh setup 區塊時 setup 是 null", () => {
    expect(parseVerification("```sh\nnpm test\n```").setup).toBeNull();
  });

  it("指令或預期結果沒有用 code span 寫時，說明是哪一列", () => {
    const bad = "| # | 條件 | 指令 | 預期結果 |\n|---|---|---|---|\n| 3 | 頁面 | curl 首頁 | 200 |";
    expect(() => parseVerification(bad)).toThrow("第 3 列");
  });
});

describe("執行與比對", () => {
  it("指令欄寫「讀程式」的列，標成要讀程式，不執行", () => {
    const results = run(parseVerification(body));
    expect(results.find((r) => r.id === "2b")).toEqual({ id: "2b", title: "畫面", status: "read", note: "`src/app/page.tsx` 的表單" });
  });

  it("前置步驟設定的變數，後面的列用得到；管線照常執行", () => {
    expect(run(parseVerification(body)).map((r) => [r.id, r.status])).toEqual([
      ["1", "pass"],
      ["2a", "pass"],
      ["2b", "read"],
    ]);
  });

  it("實際輸出去掉前後空白後和預期逐字相同才算通過", () => {
    const v: Verification = {
      setup: null,
      checks: [
        { id: "1", title: "前後空白不算", kind: "run", command: "echo '   Tests  2 passed   '", expected: "Tests  2 passed" },
        { id: "2", title: "中間的空白要一樣", kind: "run", command: "echo 'Tests 2 passed'", expected: "Tests  2 passed" },
        { id: "3", title: "多一行就不同", kind: "run", command: "echo ok; echo extra", expected: "ok" },
      ],
    };
    expect(run(v)).toEqual([
      { id: "1", title: "前後空白不算", status: "pass", actual: "Tests  2 passed" },
      { id: "2", title: "中間的空白要一樣", status: "fail", expected: "Tests  2 passed", actual: "Tests 2 passed" },
      { id: "3", title: "多一行就不同", status: "fail", expected: "ok", actual: "ok\nextra" },
    ]);
  });

  it("指令結束碼不是 0 時，實際輸出照樣比對；指令裡的 exit 不會中斷後面的列；stderr 也算輸出", () => {
    const v: Verification = {
      setup: null,
      checks: [
        { id: "1", title: "失敗的 grep", kind: "run", command: "echo abc | grep -q xyz && echo ok", expected: "ok" },
        { id: "2", title: "exit", kind: "run", command: "echo bye; exit 3", expected: "bye" },
        { id: "3", title: "stderr", kind: "run", command: "echo oops >&2", expected: "oops" },
      ],
    };
    expect(run(v).map((r) => [r.id, r.status])).toEqual([
      ["1", "fail"],
      ["2", "pass"],
      ["3", "pass"],
    ]);
  });

  it("一列的指令有語法錯誤時只有那一列未通過，看得到錯誤訊息；後面的列照常執行；指令裡的單引號原樣保留", () => {
    const v: Verification = {
      setup: null,
      checks: [
        { id: "1", title: "引號沒配對", kind: "run", command: "echo 'unterminated", expected: "unterminated" },
        { id: "2", title: "後面的列", kind: "run", command: "echo after", expected: "after" },
        { id: "3", title: "單引號", kind: "run", command: "echo 'a b' \"it's\"", expected: "a b it's" },
      ],
    };
    const results = run(v);
    expect(results.map((r) => [r.id, r.status])).toEqual([
      ["1", "fail"],
      ["2", "pass"],
      ["3", "pass"],
    ]);
    expect(results[0]).toMatchObject({ status: "fail", actual: expect.stringContaining("unexpected EOF") });
  });

  it("前置步驟有語法錯誤時，回報前置步驟失敗", () => {
    const v: Verification = { setup: "X='unterminated", checks: [{ id: "1", title: "a", kind: "run", command: "echo hi", expected: "hi" }] };
    expect(run(v).map((r) => r.status)).toEqual(["skipped"]);
  });

  it("前置步驟中間任何一行失敗時，不跑後面的列，回報前置步驟失敗", () => {
    const v: Verification = {
      setup: "false\nREADY=1",
      checks: [
        { id: "1", title: "a", kind: "run", command: "echo should-not-run", expected: "should-not-run" },
        { id: "2", title: "b", kind: "read", note: "看程式" },
      ],
    };
    const nonce = "test";
    let output = "";
    try {
      execFileSync("bash", ["-c", buildRunScript(v, nonce)], { encoding: "utf8" });
    } catch (err) {
      output = String((err as { stdout?: string }).stdout ?? "");
    }
    const parsed = parseRunOutput(output, v.checks.length, nonce);
    expect(output).not.toContain("should-not-run");
    expect(parsed.setupFailed).toBe(true);
    expect(judge(v, parsed).map((r) => r.status)).toEqual(["skipped", "read"]);
  });
});

describe("報表", () => {
  it("列出每一列的結果，未通過的附上預期和實際；有未通過時 allPassed 是 false", () => {
    const results = run({
      setup: null,
      checks: [
        { id: "1", title: "a", kind: "run", command: "echo 200", expected: "200" },
        { id: "2", title: "b", kind: "run", command: "echo '2 passed | 1 failed'", expected: "3 passed" },
        { id: "3", title: "c", kind: "read", note: "讀表單" },
      ],
    });
    expect(formatReport(results, false)).toBe(
      [
        "| # | 結果 | 說明 |",
        "|---|---|---|",
        "| 1 | 通過 |  |",
        "| 2 | 未通過 | 預期 `3 passed`，實際 `2 passed \\| 1 failed` |",
        "| 3 | 要讀程式 | 讀表單 |",
        "",
        "通過 1、未通過 1、要讀程式 1。",
      ].join("\n"),
    );
    expect(allPassed(results)).toBe(false);
  });

  it("全部通過（要讀程式的列另外處理）時 allPassed 是 true；前置步驟失敗時報表寫明", () => {
    expect(allPassed([{ id: "1", title: "a", status: "pass", actual: "ok" }, { id: "2", title: "b", status: "read", note: "" }])).toBe(true);
    expect(allPassed([{ id: "1", title: "a", status: "skipped" }])).toBe(false);
    expect(formatReport([{ id: "1", title: "a", status: "skipped" }], true)).toContain("前置步驟失敗，驗收的指令都沒有執行。");
  });
});
