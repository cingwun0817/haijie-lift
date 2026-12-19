// npm run verify:pr -- <PR 編號>：照 PR 說明的驗收表格逐列執行、比對預期結果，只印出短表。
// 格式見 docs/agents/pr-verification.md。
//
// 在 PR 分支所在的 worktree 執行：先跑型別檢查、lint、單元測試，再在同一個 shell 跑前置步驟（`sh setup` 區塊）
// 和驗收表格的每一列。全部通過時結束碼是 0（「讀程式」的列另外交給驗收的人判斷）。
//
// 不用 GitHub 時：npm run verify:pr -- --body-file <PR 說明的檔案> [--cwd <目錄>]
// 寫表格時只想跑表格：加 --table-only，略過型別檢查、lint、單元測試（結束碼只看表格；驗收時不能用）。
//
// 整體最多跑 9 分鐘（在 Claude Code 的 Bash 工具上限 10 分鐘以內），超過就停下並在報表寫明。

import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { allPassed, buildRunScript, formatReport, judge, parseRunOutput, parseVerification } from "@/pr-verify/verification";

/** 整體的時間上限 */
const BUDGET_MS = 9 * 60 * 1000;
const deadline = Date.now() + BUDGET_MS;
const remaining = () => Math.max(1000, deadline - Date.now());

/** 子程序沒有正常結束的原因（逾時、被中斷、啟動失敗）；正常結束時是 null */
function interruption(result: { error?: Error; signal: NodeJS.Signals | null }): string | null {
  if (result.error && "code" in result.error && result.error.code === "ETIMEDOUT") return "超過 9 分鐘的時間上限，被停下";
  if (result.error) return `啟動失敗：${result.error.message}`;
  if (result.signal) return `被中斷（${result.signal}）`;
  return null;
}

type Options = { pr: string | null; bodyFile: string | null; cwd: string | null; tableOnly: boolean };

function parseArgs(argv: string[]): Options {
  const options: Options = { pr: null, bodyFile: null, cwd: null, tableOnly: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--table-only") options.tableOnly = true;
    else if (argv[i] === "--body-file") options.bodyFile = argv[++i] ?? null;
    else if (argv[i] === "--cwd") options.cwd = argv[++i] ?? null;
    else options.pr = argv[i].replace(/^#/, "");
  }
  return options;
}

/** 分支簽出在哪個 worktree */
function worktreeOf(branch: string): string | null {
  const list = execFileSync("git", ["worktree", "list", "--porcelain"], { encoding: "utf8" });
  let path: string | null = null;
  for (const line of list.split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
    if (line === `branch refs/heads/${branch}`) return path;
  }
  return null;
}

/** 跑一個 npm 指令，回傳是否成功和最後幾行輸出 */
function npm(cwd: string, args: string[]): { ok: boolean; output: string } {
  const result = spawnSync("npm", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: remaining() });
  const stopped = interruption(result);
  return {
    ok: result.status === 0 && !stopped,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}${stopped ? `\n（${stopped}）` : ""}`,
  };
}

function lastLines(text: string, n: number): string {
  return text.trimEnd().split("\n").slice(-n).join("\n");
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  let body: string;
  let cwd: string;
  if (options.bodyFile) {
    body = readFileSync(options.bodyFile, "utf8");
    cwd = options.cwd ?? process.cwd();
  } else if (options.pr) {
    const pr = JSON.parse(execFileSync("gh", ["pr", "view", options.pr, "--json", "body,headRefName"], { encoding: "utf8" })) as {
      body: string;
      headRefName: string;
    };
    body = pr.body;
    const found = options.cwd ?? worktreeOf(pr.headRefName);
    if (!found) {
      console.error(`找不到簽出分支 ${pr.headRefName} 的 worktree；用 --cwd 指定目錄`);
      process.exit(2);
    }
    cwd = found;
  } else {
    console.error("用法：npm run verify:pr -- <PR 編號>，或 --body-file <檔案> [--cwd <目錄>]");
    process.exit(2);
  }

  const verification = parseVerification(body);
  console.log(`目錄：${cwd}`);
  if (verification.checks.length === 0) {
    console.error("PR 說明裡沒有驗收表格（第 3、4 欄是「指令」「預期結果」的表格），見 docs/agents/pr-verification.md");
    process.exit(2);
  }

  // 基本檢查：失敗時印出最後幾行，方便找原因
  const base = options.tableOnly
    ? []
    : [
        { name: "型別檢查", result: npm(cwd, ["run", "typecheck"]) },
        { name: "lint", result: npm(cwd, ["run", "lint"]) },
        { name: "單元測試", result: npm(cwd, ["test"]) },
      ];
  console.log("\n## 基本檢查\n");
  if (options.tableOnly) console.log("（--table-only：沒有跑）");
  else console.log("| 項目 | 結果 |\n|---|---|");
  for (const { name, result } of base) {
    const summary = result.output.split("\n").filter((l) => /^\s*(Test Files|Tests)\s/.test(l)).map((l) => l.trim());
    console.log(`| ${name} | ${result.ok ? "通過" : "未通過"}${summary.length ? `（${summary.join("；").replaceAll("|", "\\|")}）` : ""} |`);
  }
  for (const { name, result } of base) {
    if (!result.ok) console.log(`\n### ${name}的最後 30 行\n\n\`\`\`\n${lastLines(result.output, 30)}\n\`\`\``);
  }

  // 驗收表格：前置步驟和每一列在同一個 bash 裡跑
  const nonce = randomBytes(6).toString("hex");
  // 腳本裡用 exec 2>&1 把 stderr 併進 stdout，輸出的順序和實際執行的順序一樣
  const run = spawnSync("bash", ["-c", buildRunScript(verification, nonce)], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: remaining(),
  });
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  const stopped = interruption(run);
  const parsed = parseRunOutput(run.stdout ?? "", verification.checks.length, nonce);
  const results = judge(verification, parsed);
  console.log("\n## 驗收表格\n");
  if (stopped) console.log(`**沒有跑完：${stopped}。** 沒有輸出的列是還沒跑到，不一定是錯的。\n`);
  console.log(formatReport(results, parsed.setupFailed));
  if (parsed.setupFailed || stopped) console.log(`\n### 最後 30 行的輸出\n\n\`\`\`\n${lastLines(output, 30)}\n\`\`\``);

  process.exit(!stopped && base.every((b) => b.result.ok) && allPassed(results) ? 0 : 1);
}

main();
