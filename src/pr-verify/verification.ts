// PR 驗收的比對：從 PR 說明取出前置步驟和驗收表格，組成一個 shell 腳本執行，再逐列比對實際輸出和預期結果。
// 格式見 docs/agents/pr-verification.md。這裡都是純函式，執行和讀 PR 在 scripts/verify-pr.ts。

/** 驗收表格的一列 */
export type Check =
  | { id: string; title: string; kind: "run"; command: string; expected: string }
  /** 指令欄寫「讀程式」：不執行，交給驗收的人讀程式判斷；note 是指令欄裡其他的說明 */
  | { id: string; title: string; kind: "read"; note: string };

export type Verification = {
  /** `sh setup` 程式碼區塊的內容；沒有時是 null */
  setup: string | null;
  checks: Check[];
};

/** 一列的結果 */
export type CheckResult =
  | { id: string; title: string; status: "pass"; actual: string }
  | { id: string; title: string; status: "fail"; expected: string; actual: string }
  | { id: string; title: string; status: "read"; note: string }
  /** 前置步驟失敗，沒有執行 */
  | { id: string; title: string; status: "skipped" };

const READ_CODE = "讀程式";

/** 表格的一列切成欄位；`\|` 是欄位裡的 `|`，不是分隔 */
function splitRow(line: string): string[] {
  const body = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "\\" && body[i + 1] === "|") {
      current += "\\|";
      i++;
    } else if (body[i] === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += body[i];
    }
  }
  cells.push(current.trim());
  return cells;
}

/** 欄位裡的 code span（`…`），`\|` 還原成 `|` */
function codeSpans(cell: string): string[] {
  return [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1].replaceAll("\\|", "|"));
}

function isSeparator(line: string): boolean {
  return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/.test(line.trim());
}

/** 驗收表格：表頭的第 3、4 欄是「指令」「預期結果」 */
function isVerificationHeader(cells: string[]): boolean {
  return cells.length >= 4 && cells[2] === "指令" && cells[3] === "預期結果";
}

/** 取出 `sh setup` 程式碼區塊 */
function parseSetup(body: string): string | null {
  const match = body.match(/^```sh setup[ \t]*\r?\n([\s\S]*?)^```/m);
  return match ? match[1].replace(/\r/g, "") : null;
}

export function parseVerification(body: string): Verification {
  const lines = body.replace(/\r/g, "").split("\n");
  const checks: Check[] = [];
  let inTable = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim().startsWith("|")) {
      inTable = false;
      continue;
    }
    const cells = splitRow(line);
    if (!inTable) {
      // 表頭的下一行是分隔線才是表格
      if (isVerificationHeader(cells) && isSeparator(lines[i + 1] ?? "")) {
        inTable = true;
        i++;
      }
      continue;
    }
    const [id, title, command, expected] = cells;
    if (command.startsWith(READ_CODE)) {
      checks.push({ id, title, kind: "read", note: command.slice(READ_CODE.length).replace(/^[：:\s]+/, "") });
      continue;
    }
    const [cmd] = codeSpans(command);
    const [exp] = codeSpans(expected ?? "");
    if (cmd === undefined || exp === undefined) {
      throw new Error(`第 ${id} 列的指令和預期結果都要用一個 code span（\`…\`）寫，或在指令欄寫「讀程式」`);
    }
    checks.push({ id, title, kind: "run", command: cmd, expected: exp });
  }
  return { setup: parseSetup(body), checks };
}

/** 每列輸出前後的標記；含隨機字串，不會和指令的輸出撞在一起 */
export function markers(nonce: string) {
  return {
    setupFailed: `@@VERIFY-${nonce}-SETUP-FAILED@@`,
    begin: (index: number) => `@@VERIFY-${nonce}-BEGIN-${index}@@`,
    end: (index: number) => `@@VERIFY-${nonce}-END-${index}@@`,
  };
}

/** 包成 shell 的單引號字串，內容原樣保留 */
function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

/**
 * 組成一個 bash 腳本：先跑前置步驟，失敗就印出標記並結束；
 * 再依序在同一個 shell 跑每一列的指令（前置步驟設定的變數和函式都用得到），輸出前後加上標記。
 * 前置步驟和每一列都用 eval 執行：語法錯誤只算那一段失敗，不會讓 bash 整個結束、吞掉後面的列。
 * 每列在子 shell 裡跑，指令裡的 exit 不會中斷後面的列。stderr 併進 stdout。
 */
export function buildRunScript(verification: Verification, nonce: string): string {
  const m = markers(nonce);
  const parts: string[] = ["exec 2>&1"];
  if (verification.setup) {
    // 前置步驟任何一行失敗就結束（set -e），結束時還沒跑完前置步驟就印出標記；變數留在同一個 shell
    parts.push(
      [
        `__verify_setup_done=0`,
        `trap '[ "$__verify_setup_done" = 1 ] || echo "${m.setupFailed}"' EXIT`,
        `set -e`,
        `eval ${shellQuote(verification.setup)}`,
        `set +e`,
        `__verify_setup_done=1`,
      ].join("\n"),
    );
  }
  verification.checks.forEach((check, index) => {
    if (check.kind !== "run") return;
    parts.push(`echo '${m.begin(index)}'\n( eval ${shellQuote(check.command)} )\necho '${m.end(index)}'`);
  });
  return parts.join("\n");
}

/** 依標記切出每列的輸出；setupFailed 時前置步驟失敗 */
export function parseRunOutput(output: string, count: number, nonce: string): { setupFailed: boolean; outputs: (string | null)[] } {
  const m = markers(nonce);
  const outputs: (string | null)[] = [];
  for (let index = 0; index < count; index++) {
    const begin = output.indexOf(`${m.begin(index)}\n`);
    const end = output.indexOf(m.end(index), begin);
    outputs.push(begin < 0 || end < 0 ? null : output.slice(begin + m.begin(index).length + 1, end));
  }
  return { setupFailed: output.includes(m.setupFailed), outputs };
}

/** 實際輸出去掉前後空白後和預期逐字相同才算通過 */
export function judge(verification: Verification, run: { setupFailed: boolean; outputs: (string | null)[] }): CheckResult[] {
  return verification.checks.map((check, index) => {
    const { id, title } = check;
    if (check.kind === "read") return { id, title, status: "read", note: check.note };
    if (run.setupFailed) return { id, title, status: "skipped" };
    const actual = (run.outputs[index] ?? "").trim();
    return actual === check.expected.trim()
      ? { id, title, status: "pass", actual }
      : { id, title, status: "fail", expected: check.expected, actual };
  });
}

/** 全部執行的列都通過（要讀程式的列另外處理） */
export function allPassed(results: CheckResult[]): boolean {
  return results.every((r) => r.status === "pass" || r.status === "read");
}

const STATUS_LABEL: Record<CheckResult["status"], string> = {
  pass: "通過",
  fail: "未通過",
  read: "要讀程式",
  skipped: "沒執行（前置步驟失敗）",
};

/** 短表：只有未通過的列附上預期和實際的輸出 */
export function formatReport(results: CheckResult[], setupFailed: boolean): string {
  const lines = ["| # | 結果 | 說明 |", "|---|---|---|"];
  for (const r of results) {
    const detail =
      r.status === "fail"
        ? `預期 \`${oneLine(r.expected)}\`，實際 \`${oneLine(r.actual) || "（沒有輸出）"}\``
        : r.status === "read"
          ? oneLine(r.note)
          : "";
    lines.push(`| ${r.id} | ${STATUS_LABEL[r.status]} | ${detail} |`);
  }
  const counts = (s: CheckResult["status"]) => results.filter((r) => r.status === s).length;
  const summary = setupFailed
    ? "前置步驟失敗，驗收的指令都沒有執行。"
    : `通過 ${counts("pass")}、未通過 ${counts("fail")}、要讀程式 ${counts("read")}。`;
  return `${lines.join("\n")}\n\n${summary}`;
}

/** 報表的表格裡不能有換行和 | */
function oneLine(text: string): string {
  return text.replace(/\s*\n\s*/g, " ⏎ ").replaceAll("|", "\\|").slice(0, 300);
}
