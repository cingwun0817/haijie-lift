# haijie-lift

## 介面驗收

每次新增或修改畫面（後台頁面、表單、版型），在回報完成或提交之前，都要用 Claude in Chrome 對 `docker compose up` 起來的開發環境做一輪端對端驗收：

1. 走過這次改動的每條使用者路徑：成功送出、每一種驗證失敗和規則錯誤（例如編號重複）、取消，以及登入、登出等前後流程。
2. 每一步都截圖，確認畫面乾淨、好看、現代；在桌面寬度（約 1470px）和手機寬度（約 400px）各看一次。
3. 讀取 console，確認沒有錯誤、警告或 hydration mismatch。

完成標準：每條路徑都實際點過、看過截圖，console 也是乾淨的。不能只靠 curl 或伺服器端渲染的 HTML 判斷完成。發現的問題修好後，重跑受影響的路徑。這是由代理人操作瀏覽器做的驗收，不是提交進 repo 的自動化測試（spec 寫明後台 v1 不做自動化端對端測試）。

## Agent skills

### Issue tracker

Issues and specs are tracked in this repo's GitHub Issues (cingwun0817/haijie-lift) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
