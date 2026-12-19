---
name: verify-pr
description: 用 Sonnet 驗收 haijie-lift 的 PR，照 PR 說明的驗收表格比對，全部通過就合併。使用者說「驗收 PR」「/verify-pr 84」時使用。
argument-hint: <PR 編號>
---

驗收 PR #$ARGUMENTS。

1. 用 Agent 工具叫用 `pr-verifier` 子代理人（`.claude/agents/pr-verifier.md`，用 Sonnet），prompt 寫「驗收 PR #$ARGUMENTS」。讓它在背景執行。
   - `pr-verifier` 還沒載入時（剛加入的子代理人要重新開啟 session 才會出現），改用 `general-purpose`、`model: sonnet`，prompt 寫「讀 `.claude/agents/pr-verifier.md`，照它驗收 PR #$ARGUMENTS」。
2. 不要自己重跑它做過的檢查，也不要在這個對話裡跑 `npm run verify:pr`：這是為了讓指令輸出留在 Sonnet 那邊，不進到這個對話。
3. 收到報告後，用繁體中文告訴使用者：
   - 有沒有合併。
   - 基本檢查和驗收表格的結果，未通過的列附上預期和實際。
   - 「要讀程式」的列判斷的結果。
   - 沒合併時要誰做什麼。
4. 合併了的話，照 CLAUDE.md「每合併一個 PR，其他還開著的 PR 都要重新併入 `main`、重新驗收」，列出其他還開著、目標是 `main` 的 PR，問使用者要不要接著驗收。
