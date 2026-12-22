# haijie-lift

自走車預約管理系統。規格見 [`docs/spec.md`](docs/spec.md)，名詞見 [`GLOSSARY.md`](GLOSSARY.md)。

接上真正的 LINE 官方帳號（Messaging API、LINE Login、cloudflared、圖文選單、手機驗收）：見 [`docs/line-setup.md`](docs/line-setup.md)。

> ⚠️ **以下是開發環境，僅限開發使用。**
> `docker-compose.yml` 使用固定的開發用密碼、把資料庫埠開放到本機，並以 `next dev` 執行。
> 不要拿來部署正式環境。

## 啟動開發環境

需要 Docker（含 Docker Compose）。

```sh
docker compose up
```

- 會啟動 MariaDB 和 Next.js（`next dev`），第一次啟動要等 `npm install` 跑完。
- 平台：<http://localhost:3000>（未登入時會導向登入頁）
  - 所有人用 LINE Login 登入。只有**已啟用**的人能進平台；尚未加入、待啟用、已停用的人看到對應的說明頁。管理者和最高管理者進管理頁面，角色為使用者的人進不了。
  - 登入有效 7 天；每次請求都重新讀目前的角色和狀態，停用或降級在下一個請求就生效。
  - **系統管理員**用登入頁下方的「系統管理員登入」，以帳號密碼登入。
- Next.js 啟動時會自動建立資料表結構（`src/db/migrations.ts`）。
- **第一次啟動**時，若資料庫中還沒有系統管理員，會用環境變數 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 建立**系統管理員**帳號（全系統唯一一個用帳號密碼登入、不綁 LINE 的帳號，權限和最高管理者相同，見 [ADR-0001](docs/adr/0001-line-login-roles-on-user.md)），密碼以 scrypt 雜湊儲存。之後修改這兩個變數**不會**覆蓋已存在的帳號。

開發用的預設值（可在執行前用環境變數或 `.env` 覆寫）：

| 變數 | 預設值 | 說明 |
| --- | --- | --- |
| `DATABASE_URL` | `mysql://haijie:haijie@db:3306/haijie` | 平台連的 MariaDB，預設連 compose 裡的 `db` 服務。容器內 host 要寫 `db`；不用 docker、直接在本機跑 `npm run dev` 時的寫法見 [`.env.example`](.env.example) |
| `ADMIN_USERNAME` | `admin` | 第一次啟動時建立的系統管理員帳號 |
| `ADMIN_PASSWORD` | `admin-dev-password` | 第一次啟動時建立的系統管理員密碼 |
| `SESSION_SECRET` | 開發用固定字串 | 簽署登入 session 的金鑰，至少 32 字元 |
| `DEV_MODE` | `true` | 開發模式：開啟 LINE 模擬器（<http://localhost:3000/dev/line>）。`NODE_ENV=production` 時一定關閉，設定了會拒絕啟動 |
| `LINE_CHANNEL_SECRET` | （空） | 驗證 LINE webhook 簽章；留空時 `/api/line/webhook` 一律回應 503 |
| `LINE_CHANNEL_ACCESS_TOKEN` | （空） | Messaging API 的 Channel access token（長期），用來真正送出回覆和推播。**開發模式一律用記錄用的假客戶端**（送到 LINE 模擬器），不會用到它；`DEV_MODE=false` 且設定了這個值時才送到 LINE；`DEV_MODE=false` 又沒有設定時，回覆和推播只記錄錯誤。呼叫 LINE 失敗（4xx/5xx、10 秒逾時）時記錄錯誤，webhook 仍回應 200，LINE 不會重送 |
| `LINE_LOGIN_CHANNEL_ID` | （空） | 平台 LINE Login 的 channel ID。LINE Login channel 必須和 Messaging API channel 在同一個 provider 底下 |
| `LINE_LOGIN_CHANNEL_SECRET` | （空） | 平台 LINE Login 的 channel secret |
| `APP_BASE_URL` | （空） | 平台對外的網址，例如 `https://lift.example.com`；LINE Login 的 callback 是 `<APP_BASE_URL>/api/auth/line/callback`，要在 LINE Developers 後台登記。三個 LINE Login 變數沒有都設定時，登入頁的「用 LINE 登入」會停用。使用者被啟用時的推播也會附上這個平台網址（沒有設定時不附連結） |
| `LINE_ADD_FRIEND_URL` | （空） | 官方帳號的加好友連結，格式是 `https://line.me/R/ti/p/@xxxxxxx`。用在尚未加入的人登入時的說明頁；使用者頁的「到 LINE 預約」也從這裡取得官方帳號 ID，留空或取不出 ID（例如 `lin.ee` 短網址）時改成讓使用者複製預約文字 |
| `APP_VERSION` | （空） | 健康檢查回報的部署版本（git commit 短 SHA）。沒設定時用 `next build`（開發時是 `next dev`）當下的 git commit；都取不到時回報 `null`。開發用的容器裡沒有 git，所以是 `null` |
| `DB_HOST_PORT` | `3306` | MariaDB 對本機開放的埠 |
| `APP_HOST_PORT` | `3000` | Next.js 對本機開放的埠 |

`DEV_MODE=false` 時（例如透過 cloudflared 公開平台），`SESSION_SECRET` 還是預設值、或系統管理員的密碼還能用預設的 `admin-dev-password` 登入，平台會**拒絕啟動**並在 log 說明修法（`src/auth/insecure-defaults.ts`）。`ADMIN_PASSWORD` 只在第一次建立帳號時生效，已經建過的話要 `docker compose down -v` 重建（會清空開發資料），見 [`docs/line-setup.md`](docs/line-setup.md) 第 3 步。

### 健康檢查

`GET /heartbeat` 公開、不需要登入，給監控服務、部署後的 health check 和人工查看系統狀態使用：

```json
{ "status": "ok", "timestamp": "2026-12-16T11:40:00+08:00", "version": "cd3f90e", "uptimeSeconds": 86400, "app": { "status": "ok" }, "line": { "status": "ok" } }
```

- 資料庫在伺服器內部執行 `SELECT 1`（逾時 2 秒），連不上或逾時時 `status` 是 `down`、HTTP 503。
- LINE：`LINE_CHANNEL_SECRET`、`LINE_CHANNEL_ACCESS_TOKEN` 都有設定，且呼叫 Messaging API 的 bot info 驗證 token 有效時是 `ok`，否則 `line.status` 和整體 `status` 是 `degraded`（HTTP 200）。LINE 的檢查結果快取 5 分鐘；開發模式不呼叫 LINE，回 `ok`。
- 回應不含任何資料庫或 LINE 的細節，失敗原因只記在伺服器 log（`[health]` 開頭）。回應標頭有 `Cache-Control: no-store`。實作在 `src/health/health.ts`。

### 環境變數範本

| 範本 | 用途 | 用法 |
| --- | --- | --- |
| [`.env.example`](.env.example) | 開發環境：docker compose 讀的 `.env` | `cp .env.example .env` 後填寫要覆寫的值；留空的用 `docker-compose.yml` 的預設值。只用預設值時不需要 `.env` |
| [`deploy/production.env.example`](deploy/production.env.example) | 正式環境：Next.js 直接跑在 Ubuntu 上（`next build` + `next start`），由 systemd 的 `EnvironmentFile` 讀取，不經過 docker compose | 複製到主機上 repo 以外的位置（例如 `/etc/haijie-lift/production.env`）填寫，`chmod 600`，在 systemd unit 加上 `EnvironmentFile=` 指向它 |

每個變數的用途、是否必填、開發模式下要不要設，寫在範本裡各行上方的註解；上面的表格是開發用的預設值。範本只放空值或假值，填好的 `.env` 和正式環境的檔案都不能進版控（`.env`、`.env.local`、`deploy/production.env` 已列在 `.gitignore`）。

### 開發模式：模擬 LINE 登入

還沒有 LINE Login channel 前，登入頁會多一個「模擬 LINE 登入（開發模式）」，或直接開 <http://localhost:3000/dev/login>：選任何一位使用者，當作他用 LINE 登入平台，也可以模擬尚未加入的 LINE 帳號。登入後的流程和真正的 LINE Login 相同（`completeLineLogin`）。開發模式關閉時這一頁和它的 Server Action 一律 404。

### 開發模式：LINE 模擬器

還沒接上 LINE 官方帳號前，用 <http://localhost:3000/dev/line> 模擬 LINE 使用者：新增模擬使用者、加好友、傳文字、封鎖、點圖文選單。事件經過和真正 webhook 相同的 LINE 轉接層，回覆和推播送到記錄用的假客戶端，顯示在對話中；系統管理員或管理者在後台啟用使用者後，推播也會出現在那位使用者的對話裡。

已啟用的使用者點「預約自走車」時，官方帳號會先回一個快速回覆的日期選擇器（範圍是回覆當下的今天到 14 天後；圖文選單本身是固定的，沒辦法每天更新範圍），選好日期、用快速回覆選廠區後，回一張列出該廠區全部車況的 Flex 卡片。模擬器會在對話下方顯示最後一則訊息的快速回覆，Flex 卡片上的按鈕也都可以直接按（「開啟平台」會開新分頁）。點「我的預約」會用輪播列出今天以後的有效預約，預約日前一天 23:59 以前可以按「取消」，確認後才取消。後台首頁是車況表（自走車 × 14 天，預設從今天起，可以往前翻看過去的日子，或用日期選擇器選開始日）。

圖文選單是 4 格：預約自走車、我的預約、報修、開啟平台。模擬器裡的「開啟平台」會在新分頁開啟平台首頁。角色為使用者的人登入平台後只看得到唯讀頁面：可預約的自走車（選一段日期和廠區，日期範圍和聊天室相同；按「預約」會帶著內容開啟 LINE 聊天室，在聊天室完成預約）、自己今天以後的預約和本月未充電違規；管理頁面一律導回首頁。

### 圖文選單（正式的官方帳號）

圖文選單的定義在 `src/line/rich-menu.ts`：`richMenuDefinition(<平台網址>)` 產生 Messaging API [建立圖文選單](https://developers.line.biz/en/reference/messaging-api/#create-rich-menu) 用的 JSON（2500 × 1686，2 × 2 四格）。前三格送出 postback（`action=reserve`、`action=my-reservations`、`action=repair`），「開啟平台」是開啟平台網址（`APP_BASE_URL`）的 URI 動作（v1 不使用 LIFF）。

```sh
npm run line:rich-menu
```

讀 `.env`（或環境變數）的 `LINE_CHANNEL_ACCESS_TOKEN` 和 `APP_BASE_URL`，建立圖文選單、上傳圖片 `assets/line/rich-menu.png`、設為預設，再刪掉同名（「自走車預約」）的舊選單，所以可以重複執行；上傳或設為預設失敗時會刪掉這次建立的選單，舊的維持原狀。改了 `APP_BASE_URL` 要重新執行。圖片的原稿是 `assets/line/rich-menu.svg`，修改後用 `rsvg-convert -w 2500 -h 1686 assets/line/rich-menu.svg -o assets/line/rich-menu.png` 重新產生。

模擬的對話記錄只存在記憶體，伺服器重新啟動後會清空；系統裡已有的使用者仍會列在模擬器中。

要清空開發資料（包括系統管理員帳號）重新開始：

```sh
docker compose down -v
```

### 網站圖示（favicon）

網站圖示沿用平台的品牌標誌（`src/app/brand-mark.tsx`：藍色漸層圓角方塊加白色車子），依 Next.js App Router 的檔名慣例放在 `src/app/`，每頁的 `<head>` 會自動加上連結：

| 檔案 | 用途 | 原稿 |
|---|---|---|
| `src/app/icon.svg` | 瀏覽器分頁 | `assets/brand/icon.svg` |
| `src/app/favicon.ico` | 舊瀏覽器（內含 16×16、32×32） | `assets/brand/icon.svg` |
| `src/app/apple-icon.png` | iOS 加到主畫面（180×180） | `assets/brand/apple-icon.svg` |

分頁圖示的車子比後台的標誌大（72%，標誌是 50%），16×16 時才看得出是車子；iOS 會自己切圓角，所以 `apple-icon.svg` 是滿版方塊。改了原稿後重新產生（需要 `rsvg-convert`，macOS：`brew install librsvg`）：

```sh
npm run brand:icons
```

## 執行測試

```sh
npm install

# 單元測試：預約規則模組 + 記憶體版儲存，不需要 Docker
npm test

# 整合測試：接 MariaDB。先啟動資料庫
docker compose up -d db
npm run test:int

# 全部
npm run test:all

# 型別檢查
npm run typecheck

# ESLint（Next.js 官方設定 + TypeScript、React Hooks 規則）
npm run lint
```

`typescript` 套件指向 `@typescript/typescript6`（typescript-eslint 需要 TypeScript 6 的 API，還不支援 TypeScript 7）；TypeScript 7 以 `@typescript/native` 安裝，`npm run typecheck` 的 `tsc` 是 TypeScript 7。等 typescript-eslint 支援 TypeScript 7 後再改回來。

整合測試預設連到 `mysql://haijie:haijie@127.0.0.1:3306/haijie_test`（docker compose 第一次建立資料庫時會一併建立 `haijie_test`），可用 `TEST_DATABASE_URL` 覆寫；資料庫名稱必須含有 `test`，測試會清空它的資料表。

如果 `haijie_test` 不存在（例如資料庫 volume 是在加入初始化腳本之前建立的），執行 `docker compose down -v` 重建，或手動執行 `docker/mariadb/init/01-test-database.sql`。

## 多 worktree 開發

同時在多個 git worktree 開發時，每個 worktree 要用自己的 compose 專案、埠號和測試資料庫，否則埠號會撞，整合測試也會互相清掉資料表。建立 worktree 後執行：

```sh
bash scripts/worktree-setup.sh
```

（Orca 建立 worktree 時的設定掛鉤會自動執行這一行。）腳本會：

- 執行 `npm ci`。
- 依 worktree 的絕對路徑算出固定的偏移值 N（1–999），在這個 worktree 的 `.env` 寫入：

  | 變數 | 值 |
  | --- | --- |
  | `COMPOSE_PROJECT_NAME` | `haijie-lift-<資料夾名稱>-N`：容器和 volume 各自獨立 |
  | `DB_HOST_PORT` | `13000 + N` |
  | `APP_HOST_PORT` | `14000 + N`：後台網址改成 `http://localhost:<APP_HOST_PORT>` |
  | `TEST_DATABASE_URL` | 指向自己的 `DB_HOST_PORT` 上的 `haijie_test` |

  `.env` 已存在時只更新這四個 key，其他設定保留。同一個路徑每次算出的值都一樣，可以重複執行。
- **不會**啟動 docker，需要時自己執行 `docker compose up -d db`（或 `docker compose up`）。
- 在主 clone 執行時只跑 `npm ci`、不改 `.env`，維持預設的 3306 / 3000 和專案名稱 `haijie-lift-dev`，既有的開發資料不受影響。

`npm run test:int` 會讀 `.env` 裡的 `TEST_DATABASE_URL`（只讀這一個 key；環境變數有設定時以環境變數為準），所以每個 worktree 的整合測試只會清空自己的資料庫。

兩個 worktree 算出的偏移值剛好相同時（埠號已被占用），用 `WORKTREE_PORT_OFFSET=<1-999> bash scripts/worktree-setup.sh` 指定另一個值。移除 worktree 前，先在裡面執行 `docker compose down -v` 清掉它的容器和 volume。

## 程式結構

| 路徑 | 內容 |
| --- | --- |
| `src/reservation/rules.ts` | **預約規則模組**：`commands`（每個指令帶上操作者、操作管道與現在時間；執行時重新讀出操作者目前的角色和狀態）與 `queries` |
| `src/reservation/permissions.ts` | **權限規則**：spec 2.1 權限表的純函式（聊天室一律套用使用者規則；管理者只能處理角色為使用者的人；最高管理者調整其他人的角色） |
| `src/reservation/store.ts` | 儲存介面 |
| `src/reservation/memory-store.ts` | 記憶體版儲存（單元測試用） |
| `src/reservation/mariadb-store.ts` | MariaDB 版儲存 |
| `src/reservation/store.contract.ts` | 兩種儲存共用的儲存測試 |
| `src/line/` | **LINE 轉接層**（簽章驗證、事件轉成指令、回覆與推播）、訊息組裝（`replies.ts`；快速回覆與 Flex 的小工具和 LINE 的上限在 `flex.ts`）、LINE 客戶端介面與記錄用的假客戶端、真正的 Messaging API 客戶端（`messaging-api.ts`；選用哪一個在 `client-choice.ts`）、圖文選單的定義與建立（`rich-menu.ts`、`rich-menu-setup.ts`）、開發模式與模擬器 |
| `scripts/` | `worktree-setup.sh`（多 worktree 開發）、`line-rich-menu.ts`（`npm run line:rich-menu`）、`brand-icons.ts`（`npm run brand:icons`） |
| `assets/line/` | 圖文選單圖片（PNG 與 SVG 原稿） |
| `assets/brand/` | 網站圖示的 SVG 原稿 |
| `src/brand/` | 網站圖示的原稿與輸出路徑（`icon-files.ts`）、把 PNG 包成 `favicon.ico`（`ico.ts`） |
| `src/lib/taipei-time.ts` | 台灣時間的日期與顯示格式 |
| `src/db/` | 連線池、資料表結構（migrations）、健康檢查用的資料庫查詢（`ping.ts`） |
| `src/health/` | 健康檢查（`GET /heartbeat`）的狀態判斷與 LINE 檢查的快取 |
| `src/auth/` | 密碼雜湊、系統管理員建立與登入、平台 session（7 天）、LINE Login、平台存取判斷（`platform.ts`：每次請求重新讀角色和狀態） |
| `src/app/` | Next.js 頁面（登入、後台、開發模式的 LINE 模擬器）、LINE webhook（`api/line/webhook`）與健康檢查（`heartbeat`） |

測試檔命名：`*.test.ts` 是單元測試，`*.int.test.ts` 是需要 MariaDB 的整合測試。
