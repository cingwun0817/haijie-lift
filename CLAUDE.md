# haijie-lift

## 畫面改動的確認

不開瀏覽器做介面驗收或端對端測試（太耗 token）。有畫面的改動，在這張 issue 自己的 worktree 啟動開發環境，用 curl 確認改到的頁面回應正常、沒有伺服器錯誤。這些 curl 寫進 PR 的驗收表格（見下面「開 PR 時的測試結果」），驗收時照表重跑。

## 開 PR 時的測試結果

開 PR 之前，重新跑 `npm run typecheck`（型別檢查）和這次改動相關的單元測試（這個分支改到或新增的 `*.test.ts`），把結果寫進 PR 說明，也在回報時告訴使用者：

1. 型別檢查有沒有錯誤。
2. 單元測試的檔案數、測試數、失敗數，並附上每個測試檔的測試數。
3. 這次新增的測試涵蓋哪些行為。每一項都要對得上實際的測試名稱，沒有測試的行為不能寫。
4. **驗收表格**：issue 的每一條驗收條件（和 code review 修正的項目）寫成「指令＋預期結果」，格式見 `docs/agents/pr-verification.md`。開 PR 前用 `npm run verify:pr -- --body-file <PR 說明的草稿> --cwd <這個 worktree>` 自己跑一次，全部通過才開 PR。

有測試失敗時，照實寫出失敗的測試和輸出，不能只寫總數。

PR 說明裡要寫英文的 `Closes #<issue 編號>`（一張 issue 一行），合併 PR 時 GitHub 才會自動關閉 issue，驗收 agent 也靠它找到對應的 issue。中文的「關閉 #88」不會連動。

## 整合測試

整合測試（`npm run test:int`，接 MariaDB）太耗 token，開發單一功能、開 PR 和驗收時都不跑，PR 說明也不寫整合測試。只有 owner 主動要求時才跑。只能靠整合測試驗證的驗收條件，在驗收表格裡改用開發資料庫的查詢驗得到的部分，其餘寫成「讀程式」（見 `docs/agents/pr-verification.md`）。

## 需求流程

新需求不分大小，一律照這個順序走，不跳步，也不在訪談完直接用 `gh issue create` 開 ticket：

1. 訪談：`/grill-with-docs`。
2. 寫 spec：`/to-spec`，開成 GitHub issue。
3. 拆 ticket：`/to-tickets`，把 spec 拆成可以各自實作的 issue。
4. 實作：`implement #<ticket 編號>`，接著走下面的「開發流程：實作與驗收」。

工作階段裡沒有某個步驟的技能時，請 owner 自己輸入那個指令，不要自己用別的方式代做。

## 開發流程：實作與驗收

每個 issue 由兩個代理人分工：實作 agent 寫，驗收 agent 驗，驗收通過後由驗收 agent 合併。

### 實作 agent（預設 Opus）

1. 寫程式，也寫測試。測試和功能一起寫進同一個 PR，不留到之後補。
2. 開 PR 前跑 `/code-review high`。code review 找到的問題直接在同一個 PR 修，不另開 issue。
3. 開 PR 前照上面「畫面改動的確認」和「開 PR 時的測試結果」做完，再開 PR。
4. 驗收退回時，由原本的實作 agent 在同一個分支修，修完再交回驗收。

### 驗收 agent（Sonnet）

只改文件的 PR（只動 `*.md` 或 `docs/`）不需要驗收，確認沒有衝突後直接合併（合併條件見下面「合併」）。

有改程式碼的 PR，用 `/verify-pr <PR 編號>` 驗收：它叫用 Sonnet 驗收子代理人 `pr-verifier`（`.claude/agents/pr-verifier.md`），在 PR 分支的 worktree 做這些事：

1. 用 `git merge origin/main` 把最新的 `main` 併入 PR 分支。不用 rebase：rebase 會改寫 commit，要強制推送才推得上去，auto mode 會擋。
2. 跑 `npm run verify:pr -- <PR 編號>`（`scripts/verify-pr.ts`）：先跑型別檢查、lint、單元測試，再照 PR 說明的驗收表格逐列執行、逐字比對預期結果，只印出短表。比對交給腳本，指令的輸出不進到模型，省 token。
3. 讀驗收表格裡標「讀程式」的列指定的程式，判斷通過或未通過。

驗收的步驟、合併的判斷和回報格式，以 `.claude/agents/pr-verifier.md` 為準。

驗收 agent 不改功能程式碼、測試和 PR 說明。併入 `main` 時如果有衝突，不自己解，回報給實作 agent 處理。

### 退回與合併

- 驗收沒過：把未通過的項目和重現方式交回原本的實作 agent 修，修完重新驗收。
- 驗收全部通過（腳本的結束碼是 0，「讀程式」的列也都通過）：由驗收 agent 直接合併，再回報結果。owner 在 2026-12-19 同意：只要驗收和測試通過就直接合併，不用再問 owner。

合併條件：

1. 只合併目標分支是 `main` 的 PR。疊在其他 PR 上的，等它改指向 `main` 後再處理。
2. 合併前，所有檢查都要在最新的 `main` 上重跑過，而且全部通過。
3. PR 有 owner 沒同意過的資料庫結構變更（新的 migration）時，不合併，先問 owner。#16、#17（兩個 PR）、#18 的 migration 已經同意過了；#71（工種 ENUM 加 `public_works`）、#72（預約主表加每天一列，見 ADR-0002）和 #75（自走車出廠序號與車號）的 schema 也在 2026-12-17 同意過了；#88（拿掉 `reservation_days` 一人一天的唯一索引，見 ADR-0003，PR #89）的 schema 在 2026-12-19 同意過了。#116（未充電違規的資料表 `uncharged_violations`，migration `0015_uncharged_violations`，PR #131）的 schema 在 2026-12-20 同意過了。#120（罰款收訖的資料表 `uncharged_fines`，migration `0016_uncharged_fines`，PR #135）的 schema 在 2026-12-20 同意過了。#170（LINE 通知發送紀錄的資料表 `reservation_notifications`，migration `0017_reservation_notifications`）的 schema 在 2026-12-21 同意過了。#202（`reservation_notifications.event` 加 `reserved`，migration `0018_reservation_notifications_reserved`）的 schema 在 2026-12-22 同意過了。
4. 用 merge commit 合併（`gh pr merge <number> --merge`），再用 `git push origin --delete <分支>` 刪除遠端分支。不用 `--delete-branch`：分支簽出在 worktree 裡時，它會動到本機的分支。
5. 合併後接著關掉這個 PR 的 worktree 和容器：在 worktree 裡 `docker compose down -v`（只刪這個 worktree 自己的容器和 volume），再到主 clone 執行 `git worktree remove <worktree>` 和 `git branch -D <分支>`。worktree 有未 commit 的改動時 `git worktree remove` 會拒絕，這時不要加 `--force`，回報給使用者。主 clone 本身不關。
   - **先確認 worktree 有自己的容器專案**：`.env` 裡要有 `COMPOSE_PROJECT_NAME`，而且不是 `haijie-lift-dev`。沒跑過 `scripts/worktree-setup.sh` 的 worktree 沒有這個設定，`docker compose` 會用 `docker-compose.yml` 預設的 `haijie-lift-dev`，也就是主 clone 的容器，這時 `down -v` 會刪掉主 clone 的開發資料庫。沒有自己的專案名稱時，跳過 `docker compose down -v`，只移除 worktree。
6. 清理完後更新主 clone：在主 clone 的 `main` 執行 `git pull --ff-only origin main`，再用 `docker compose restart app` 重啟 app，確認 `/heartbeat` 回應 200。只改文件的 PR 也要做。主 clone 不在 `main` 上，或 pull 失敗時，不要切換分支、不要強制更新，回報給使用者。

每合併一個 PR，其他還開著的 PR 都要重新併入 `main`、重新驗收。

## Agent skills

### Issue tracker

Issues and specs are tracked in this repo's GitHub Issues (cingwun0817/haijie-lift) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
