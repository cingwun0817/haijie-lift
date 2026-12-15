// 管理頁面的權限：角色為使用者的人不能進任何管理頁面，也不能呼叫管理頁面的 Server Action。
// 每個管理頁面、版型、Server Action 檔和 Route Handler（例如下載 CSV）都要先呼叫 requireManager（或包了它的 adminContext），
// 角色為使用者的人會被導回平台首頁（使用者的唯讀頁面）。新增管理頁面時忘了檢查，這個測試會失敗。

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ADMIN_DIR = fileURLToPath(new URL(".", import.meta.url));
const GUARDED = new Set(["page.tsx", "layout.tsx", "actions.ts", "route.ts"]);

function guardedFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return guardedFiles(path);
    return GUARDED.has(entry.name) ? [path] : [];
  });
}

describe("管理頁面的權限檢查", () => {
  const files = guardedFiles(ADMIN_DIR);

  it("找得到管理頁面", () => {
    expect(files.map((f) => relative(ADMIN_DIR, f))).toEqual(
      expect.arrayContaining(["layout.tsx", "page.tsx", "audit-log/export/route.ts", "lifts/[id]/page.tsx"]),
    );
  });

  it.each(files.map((f) => [relative(ADMIN_DIR, f), f]))("%s 先檢查能不能進管理頁面", (_name, file) => {
    const source = readFileSync(file, "utf8");
    expect(source).toMatch(/\b(requireManager|adminContext)\(\)/);
  });
});
