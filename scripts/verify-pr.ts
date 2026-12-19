// npm run verify:pr -- <PR 編號>：照 PR 說明的驗收表格逐列執行、比對預期結果，只印出短表。
// 格式見 docs/agents/pr-verification.md。
//
// 在 PR 分支所在的 worktree 執行：先跑型別檢查、lint、單元測試，再在同一個 shell 跑前置步驟（`sh setup` 區塊）
// 和驗收表格的每一列。全部通過時結束碼是 0（「讀程式」的列另外交給驗收的人判斷）。
//
// 不用 GitHub 時：npm run verify:pr -- --body-file <PR 說明的檔案> [--cwd <目錄>]

import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { allPassed, buildRunScript, formatReport, judge, parseRunOutput, parseVerification } from "@/pr-verify/verification";

type Options = { pr: string | null; bodyFile: string | null; cwd: string | null };

function parseArgs(argv: string[]): Options {
  const options: Options = { pr: null, bodyFile: null, cwd: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--body-file") options.bodyFile = argv[++i] ?? null;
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
  const result = spawnSync("npm", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { ok: result.status === 0, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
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
  const base = [
    { name: "型別檢查", result: npm(cwd, ["run", "typecheck"]) },
    { name: "lint", result: npm(cwd, ["run", "lint"]) },
    { name: "單元測試", result: npm(cwd, ["test"]) },
  ];
  const testSummary = base[2].result.output.split("\n").filter((l) => /^\s*(Test Files|Tests)\s/.test(l)).map((l) => l.trim());
  console.log("\n## 基本檢查\n");
  console.log("| 項目 | 結果 |\n|---|---|");
  for (const { name, result } of base) {
    console.log(`| ${name} | ${result.ok ? "通過" : "未通過"}${name === "單元測試" && testSummary.length ? `（${testSummary.join("；").replaceAll("|", "\\|")}）` : ""} |`);
  }
  for (const { name, result } of base) {
    if (!result.ok) console.log(`\n### ${name}的最後 30 行\n\n\`\`\`\n${lastLines(result.output, 30)}\n\`\`\``);
  }

  // 驗收表格：前置步驟和每一列在同一個 bash 裡跑
  const nonce = randomBytes(6).toString("hex");
  const run = spawnSync("bash", ["-c", buildRunScript(verification, nonce)], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 30 * 60 * 1000,
  });
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  const parsed = parseRunOutput(run.stdout ?? "", verification.checks.length, nonce);
  const results = judge(verification, parsed);
  console.log("\n## 驗收表格\n");
  console.log(formatReport(results, parsed.setupFailed));
  if (parsed.setupFailed) console.log(`\n### 前置步驟的最後 30 行\n\n\`\`\`\n${lastLines(output, 30)}\n\`\`\``);

  process.exit(base.every((b) => b.result.ok) && allPassed(results) ? 0 : 1);
}

main();
