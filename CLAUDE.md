# haijie-lift

## 畫面改動的確認

不開瀏覽器做介面驗收或端對端測試（太耗 token）。有畫面的改動，最多用 curl 對開發環境確認改到的頁面回應正常、沒有伺服器錯誤。

## 開 PR 時的測試結果

開 PR 之前，重新跑 `npm run typecheck`（型別檢查）和這次改動相關的單元測試（這個分支改到或新增的 `*.test.ts`），把結果寫進 PR 說明，也在回報時告訴使用者：

1. 型別檢查有沒有錯誤。
2. 單元測試的檔案數、測試數、失敗數，並附上每個測試檔的測試數。
3. 這次新增的測試涵蓋哪些行為。每一項都要對得上實際的測試名稱，沒有測試的行為不能寫。

有測試失敗時，照實寫出失敗的測試和輸出，不能只寫總數。

## 整合測試

整合測試（`npm run test:int`，接 MariaDB）不在開發中、開 PR 前或驗收時例行執行。只有 owner 允許或主動要求時才跑。沒跑的時候，PR 說明和驗收報告要寫明「整合測試這次沒跑」；只能靠整合測試驗證的驗收條件，寫成「未驗證」，不能寫通過。

## 開發流程：實作與驗收

每個 issue 由兩個代理人分工：實作 agent 寫，驗收 agent 驗，驗收通過後由驗收 agent 合併。

### 實作 agent（預設 Opus）

1. 寫程式，也寫測試。測試和功能一起寫進同一個 PR，不留到之後補。
2. 開 PR 前跑 `/code-review high`。code review 找到的問題直接在同一個 PR 修，不另開 issue。
3. 開 PR 前照上面「畫面改動的確認」和「開 PR 時的測試結果」做完，再開 PR。
4. 驗收退回時，由原本的實作 agent 在同一個分支修，修完再交回驗收。

### 驗收 agent（Sonnet）

只改文件的 PR（只動 `*.md` 或 `docs/`）不需要驗收，確認沒有衝突後直接合併（合併條件見下面「合併」）。

有改程式碼的 PR，由另一個 Sonnet agent 在同一個 worktree 驗收：

1. rebase 到最新的 `origin/main`（`git fetch origin && git rebase origin/main`）。
2. `npm run typecheck`。
3. `npm run lint`（ESLint 加入後才有；還沒加入前略過這一步）。
4. `npm test`（單元測試）。
5. 整合測試照上面「整合測試」的規則，owner 沒允許就不跑。要跑時用這個 worktree 的 `.env` 裡的資料庫（`TEST_DATABASE_URL`，見 README「多 worktree 開發」），不要指到別的 worktree 的資料庫。
6. 讀 issue（`gh issue view <number>`），逐條核對驗收條件，每一條都寫出「通過／未通過」和依據（測試名稱或程式位置）。

回報結果時寫出型別檢查、lint、單元測試的數字（有跑整合測試時也寫）和每條驗收條件的結果。

驗收 agent 不改功能程式碼。rebase 之後如果有衝突，不自己解，回報給實作 agent 處理。

### 退回與合併

- 驗收沒過：把未通過的項目和重現方式交回原本的實作 agent 修，修完重新驗收。
- 驗收全部通過：回報結果，然後由驗收 agent 直接合併。

合併條件：

1. 只合併目標分支是 `main` 的 PR。疊在其他 PR 上的，等它改指向 `main` 後再處理。
2. 合併前，所有檢查都要在最新的 `main` 上重跑過，而且全部通過。
3. PR 有 owner 沒同意過的資料庫結構變更（新的 migration）時，不合併，先問 owner。#16、#17（兩個 PR）、#18 的 migration 已經同意過了；#71（工種 ENUM 加 `public_works`）、#72（預約主表加每天一列，見 ADR-0002）和 #75（自走車出廠序號與車號）的 schema 也在 2026-12-17 同意過了。
4. 用 merge commit 合併（`gh pr merge <number> --merge --delete-branch`），合併後刪除分支。

每合併一個 PR，其他還開著的 PR 都要重新 rebase、重新驗收。

## Agent skills

### Issue tracker

Issues and specs are tracked in this repo's GitHub Issues (cingwun0817/haijie-lift) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
