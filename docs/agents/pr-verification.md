# PR 驗收表格

有改程式碼的 PR，說明裡要有一張**驗收表格**，讓驗收時照表執行、逐字比對，不用靠判斷。驗收用 `npm run verify:pr -- <PR 編號>`（`scripts/verify-pr.ts`）執行，再由 Sonnet 驗收子代理人（`.claude/agents/pr-verifier.md`，用 `/verify-pr <PR 編號>` 叫用）處理要讀程式的列並回報。

PR 說明不寫整合測試（`npm run test:int`），見 CLAUDE.md「整合測試」。

## 腳本做什麼

1. 在 PR 分支所在的 worktree 跑 `npm run typecheck`、`npm run lint`、`npm test`。這三項不用寫進表格。
2. 在同一個 bash 裡，先跑前置步驟，再依序跑表格的每一列。
3. 每一列的實際輸出（stdout 加 stderr，去掉前後空白）和預期結果**逐字**比對，最後印出短表：通過、未通過（附預期和實際）、要讀程式。
4. 基本檢查和表格的每一列都通過時，結束碼是 0。

整體最多跑 9 分鐘，超過就停下，報表會寫明「沒有跑完」並印出最後的輸出。前置步驟和每一列都用 `eval` 執行，一列有語法錯誤時，只有那一列未通過，錯誤訊息會出現在實際輸出裡。

驗收子代理人除了看腳本的結果，還會讀 issue，確認每一條驗收條件在表格裡都有對得上的列，所以：
- 每一條驗收條件都要有列。
- 「驗收條件」欄寫出它對應 issue 的哪一條。

## 前置步驟

用一個資訊字串是 `sh setup` 的程式碼區塊（整份說明只能有一個）：

````md
```sh setup
docker compose up -d
until [ "$(curl -s -o /dev/null -w '%{http_code}' http://localhost:<APP_HOST_PORT>/heartbeat)" = 200 ]; do sleep 3; done
vt() { npx vitest run --project unit "$@" 2>&1 | grep -E "Tests +"; }
```
````

- 跑在 `set -e` 底下，任何一行失敗就停下，表格的列都不跑。
- 這裡設定的變數和函式，表格的每一列都用得到，例如 `vt`、登入 cookie、測試資料的 id。
- 準備測試資料時要能重複執行，例如用 `INSERT … SELECT … WHERE NOT EXISTS (…)`，驗收可能跑好幾次。
- 不需要開發環境的 PR（只有單元測試）可以只定義 `vt`。

需要登入的頁面，用開發用的 session 金鑰簽 cookie，寫法見 #84 的 PR 說明。

## 表格

表頭的第 3、4 欄一定是「指令」「預期結果」，腳本只取這種表格。其他表格（例如每個測試檔的測試數）不受影響。

```md
| # | 驗收條件 | 指令 | 預期結果 |
|---|---|---|---|
| 2 | 新增時沒填出廠序號被擋下 | `vt src/reservation/lifts.test.ts -t "沒填出廠序號"` | `Tests  1 passed \| 18 skipped (19)` |
| 13a | 9 個頁面回應正常 | `for p in …; do curl -s -o /dev/null -w '%{http_code}\n' …; done \| sort \| uniq -c \| awk '{print $1" "$2}'` | `9 200` |
| R2 | 表單存檔失敗後重送 | 讀程式：`src/app/admin/lifts/lifts-table.tsx` 的 `LiftForm`，… | 程式符合 |
```

規則：

- **一列一個檢查**。同一條驗收條件要好幾個檢查時，分成 `5a`、`5b`。
- **指令**和**預期結果**各只用一個 code span（`` `…` ``）。表格裡的 `|` 寫成 `\|`，腳本會還原。
- **預期結果是確定的輸出，而且只有一行**。指令要自己把輸出整理成一行，例如加 `| paste -sd, -`、`| uniq -c`，或寫成 `grep -q … && echo ok`。不要寫「正常」「有顯示」這種要判斷的字。
- 預期結果要**實際跑過**再填，直接貼上跑出來的輸出。`vt` 加 `-t` 時，跳過的測試數也會出現在輸出裡，例如 `2 passed | 17 skipped (19)`。
- `-t` 是正規表示式，比對的是「describe 名稱 加 測試名稱」，取測試名稱裡不含 `( ) [ ] . * + ?` 的一段就好。全形的「（）」可以照寫。
- **沒辦法用指令驗的**（表單互動、畫面的排版），指令欄寫 `讀程式：` 加上要看的檔案、函式和要確認什麼，預期結果寫「程式符合」。腳本不執行這種列，交給驗收子代理人讀程式判斷。能用指令驗的，不要寫成讀程式。
- 只能靠整合測試驗證的條件，改用開發資料庫的查詢（例如 `information_schema`）驗得到的部分，其餘寫成讀程式。

## 開 PR 前

實作 agent 開 PR 前自己先跑一次：

```sh
npm run verify:pr -- --body-file <PR 說明的草稿> --cwd <這個 worktree>
```

全部通過、要讀程式的列也自己看過，再開 PR。開了 PR 之後，可以直接用 `npm run verify:pr -- <PR 編號>`。

寫表格、反覆調整時，可以加 `--table-only` 只跑表格，略過型別檢查、lint、單元測試。驗收時不能用這個選項。
