# haijie-lift

## 介面驗收

每次新增或修改畫面（後台頁面、表單、版型），在回報完成或提交之前，都要用 Claude in Chrome 對 `docker compose up` 起來的開發環境做一輪端對端驗收：

1. 走過這次改動的每條使用者路徑：成功送出、每一種驗證失敗和規則錯誤（例如編號重複）、取消，以及登入、登出等前後流程。
2. 每一步都截圖，確認畫面乾淨、好看、現代；在桌面寬度（約 1470px）和手機寬度（約 400px）各看一次。
3. 讀取 console，確認沒有錯誤、警告或 hydration mismatch。

完成標準：每條路徑都實際點過、看過截圖，console 也是乾淨的。不能只靠 curl 或伺服器端渲染的 HTML 判斷完成。發現的問題修好後，重跑受影響的路徑。這是由代理人操作瀏覽器做的驗收，不是提交進 repo 的自動化測試（spec 寫明後台 v1 不做自動化端對端測試）。

## 開 PR 時的測試結果

開 PR 之前，重新跑 `npm run typecheck`、`npm test`（單元測試）和 `npm run test:int`（MariaDB 整合測試），把結果寫進 PR 說明，也在回報時告訴使用者：

1. 型別檢查有沒有錯誤。
2. 單元測試和整合測試分開列出檔案數、測試數、失敗數，並附上每個測試檔的測試數。
3. 這次新增的測試涵蓋哪些行為。每一項都要對得上實際的測試名稱，沒有測試的行為不能寫。

有測試失敗時，照實寫出失敗的測試和輸出，不能只寫總數。

## 開發流程：實作與驗收

每個 issue 由兩個代理人分工：實作 agent 寫，驗收 agent 驗，驗收通過後由驗收 agent 合併。

### 實作 agent（預設 Opus）

1. 寫程式，也寫測試。測試和功能一起寫進同一個 PR，不留到之後補。
2. 開 PR 前照上面「介面驗收」和「開 PR 時的測試結果」做完，再開 PR。在開發模式裡實際操作只由實作 agent 在這一步做，驗收 agent 不再重走。
3. 驗收退回時，由原本的實作 agent 在同一個分支修，修完再交回驗收。

### 驗收 agent（Sonnet）

只改文件的 PR（只動 `*.md` 或 `docs/`）不需要驗收，確認沒有衝突後直接合併（合併條件見下面「合併」）。

有改程式碼的 PR，由另一個 Sonnet agent 在同一個 worktree 驗收：

1. rebase 到最新的 `origin/main`（`git fetch origin && git rebase origin/main`）。
2. `npm run typecheck`。
3. `npm run lint`（ESLint 加入後才有；還沒加入前略過這一步）。
4. `npm test`（單元測試）。
5. `npm run test:int`（整合測試）。用這個 worktree 的 `.env` 裡的資料庫（`TEST_DATABASE_URL`，見 README「多 worktree 開發」），不要指到別的 worktree 的資料庫。
6. 讀 issue（`gh issue view <number>`），逐條核對驗收條件，每一條都寫出「通過／未通過」和依據（測試名稱或程式位置）。

驗收 agent 不在開發模式裡實際操作，那一步由實作 agent 在開 PR 前完成。回報結果時寫出型別檢查、lint、兩種測試的數字和每條驗收條件的結果。

驗收 agent 不改功能程式碼。rebase 之後如果有衝突，不自己解，回報給實作 agent 處理。

### 退回與合併

- 驗收沒過：把未通過的項目和重現方式交回原本的實作 agent 修，修完重新驗收。
- 驗收全部通過：回報結果，然後由驗收 agent 直接合併。

合併條件：

1. 只合併目標分支是 `main` 的 PR。疊在其他 PR 上的，等它改指向 `main` 後再處理。
2. 合併前，所有檢查都要在最新的 `main` 上重跑過，而且全部通過。
3. PR 有 owner 沒同意過的資料庫結構變更（新的 migration）時，不合併，先問 owner。#16、#17（兩個 PR）、#18 的 migration 已經同意過了。
4. 用 merge commit 合併（`gh pr merge <number> --merge --delete-branch`），合併後刪除分支。

每合併一個 PR，其他還開著的 PR 都要重新 rebase、重新驗收。

## Agent skills

### Issue tracker

Issues and specs are tracked in this repo's GitHub Issues (cingwun0817/haijie-lift) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
