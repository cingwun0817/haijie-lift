# 接上真正的 LINE 官方帳號

這份文件一步一步帶你把開發環境接上真正的 LINE 官方帳號，用手機走完整個流程。程式不用改，要做的是：

1. 申請 LINE 官方帳號，開啟 Messaging API（取得 Channel secret、Channel access token）。
2. 在同一個 provider 底下建立 LINE Login channel（取得 Channel ID、Channel secret，登記 callback URL）。
3. **在公開平台之前**：在 `.env` 關掉開發模式、換掉 repo 裡公開的 `SESSION_SECRET` 和系統管理員密碼，重新啟動平台，確認 `/dev/login` 回 404。
4. 在本機用 cloudflared 開一個公開的 HTTPS 網址，指向主工作區的平台。
5. 在 LINE 後台設定並驗證 webhook，關掉自動回應。
6. 執行 `npm run line:rich-menu` 建立圖文選單。
7. 照最後的清單用手機驗收。

> 文件裡的 `lift.example.com` 是範例，換成你自己在 Cloudflare 上的網域（例如 `lift.<你的網域>`）。
> 所有 secret 和 token 都只放在本機的 `.env`（已列在 `.gitignore`）或終端機裡，**不要 commit、不要貼進 issue 或 PR**。

## 0. 先準備好

- 在**主工作區**（主 clone，不是 `git worktree` 建出來的資料夾）用 Docker 跑平台：`docker compose up`，平台在 `http://localhost:<APP_HOST_PORT>`（主工作區預設 `3000`）。
  - 只在一個地方接真正的 LINE：同一個官方帳號只有一個 webhook URL，同一個 tunnel 也只該有一個 connector，多處同時跑會讓請求被分散到不同的資料庫。
- 拉到這個版本後，在主工作區再跑一次 `npm install`（`npm run line:rich-menu` 在本機執行，需要新加入的 `tsx`）。
- 一個 LINE 帳號，以及一個用 Cloudflare 管理 DNS 的網域（用臨時網址的話可以先不用，見 4B）。

## 1. LINE 官方帳號與 Messaging API channel

1. 到 [LINE Official Account Manager](https://manager.line.biz/)（或 [申請頁](https://entry.line.biz/)）建立官方帳號，一般（未認證）帳號就可以。
2. 在 Official Account Manager 開啟這個帳號 →「設定」→「Messaging API」→「啟用 Messaging API」。
   - 選擇或建立一個 **provider**（名稱自訂）。**記住是哪一個**：等一下的 LINE Login channel 一定要建在同一個 provider 底下，同一個人在兩個 channel 的 LINE user ID 才會一樣，平台登入才認得他。
   - 啟用後，[LINE Developers Console](https://developers.line.biz/console/) 的這個 provider 底下會出現一個 Messaging API channel。
3. 在 LINE Developers Console 開啟這個 Messaging API channel：
   - **Basic settings** 分頁 →「Channel secret」→ 填進 `.env` 的 `LINE_CHANNEL_SECRET`。
   - **Messaging API** 分頁最下面 →「Channel access token (long-lived)」→ 按「Issue」→ 填進 `LINE_CHANNEL_ACCESS_TOKEN`。
   - **Messaging API** 分頁上方的「Bot basic ID」（`@` 開頭）→ 加好友連結是 `https://line.me/R/ti/p/@xxxxxxx`（把 `@xxxxxxx` 換成你的 basic ID），填進 `LINE_ADD_FRIEND_URL`。使用者頁的「到 LINE 預約」也從這個連結取得官方帳號 ID，不要改用 `lin.ee` 短網址。同一頁也有 QR code，給手機加好友用。
4. Webhook 的設定在第 5 步，等公開網址準備好再做。

參考：[Messaging API 總覽](https://developers.line.biz/en/docs/messaging-api/overview/)、[取得 channel access token](https://developers.line.biz/en/docs/basics/channel-access-token/)。

## 2. LINE Login channel（同一個 provider）

1. 在 [LINE Developers Console](https://developers.line.biz/console/) 打開**第 1 步的同一個 provider** →「Create a new channel」→「LINE Login」。
   - App types 勾「Web app」。其他欄位照實填。
2. 建好之後：
   - **Basic settings** 分頁 →「Channel ID」→ `LINE_LOGIN_CHANNEL_ID`；「Channel secret」→ `LINE_LOGIN_CHANNEL_SECRET`。
   - **LINE Login** 分頁 →「Callback URL」填 `https://lift.example.com/api/auth/line/callback`（必須和 `APP_BASE_URL` 加上 `/api/auth/line/callback` 完全一樣）。
3. channel 剛建立時是「Developing」，只有這個 channel 的管理者和測試者能登入。要讓其他人（管理者、使用者）用手機登入平台，按頁面上方的「Publish」改成「Published」，或把他們加為 channel 的測試者（Roles 分頁）。

平台只要求 `openid profile` 權限，不需要申請 email 權限。參考：[LINE Login API reference](https://developers.line.biz/en/reference/line-login/)。

## 3. 先關掉開發模式、換掉公開的預設值（開 tunnel 之前一定要做）

`docker-compose.yml` 裡的 `SESSION_SECRET`、`ADMIN_PASSWORD` 預設值和 `DEV_MODE=true` 都寫在公開的 repo 裡。平台一公開到網路上：

- `DEV_MODE=true` 時，任何人都能從 `/dev/login` 冒充任何一位使用者登入，也能用 `/dev/line` 冒充 LINE 使用者。
- 知道預設的 `SESSION_SECRET` 就能自己簽出登入 cookie。
- 知道預設的 `admin` / `admin-dev-password` 就能用「系統管理員登入」。

所以**在第 4 步啟動 cloudflared 之前**，先完成這一步。

1. 產生新的 session 金鑰和系統管理員密碼（各執行一次，把輸出貼進 `.env`；不要貼到別的地方）：

   ```sh
   openssl rand -base64 48   # → SESSION_SECRET
   openssl rand -base64 24   # → ADMIN_PASSWORD（自己記好，系統管理員登入要用）
   ```

2. 在主工作區的 `.env`（沒有就新增；已在 `.gitignore`，不會被 commit）加上：

   ```sh
   # 接真正的 LINE 時要關掉開發模式：/dev/login、/dev/line 會關閉（404），
   # 回覆和推播也才會送到 LINE（開發模式一律送到 LINE 模擬器）
   DEV_MODE=false

   # 不要沿用 docker-compose.yml 裡公開的預設值
   SESSION_SECRET=<openssl rand -base64 48 的輸出>
   ADMIN_PASSWORD=<openssl rand -base64 24 的輸出>

   # Messaging API channel（第 1 步）
   LINE_CHANNEL_SECRET=
   LINE_CHANNEL_ACCESS_TOKEN=
   LINE_ADD_FRIEND_URL=https://line.me/R/ti/p/@xxxxxxx

   # LINE Login channel（第 2 步）
   LINE_LOGIN_CHANNEL_ID=
   LINE_LOGIN_CHANNEL_SECRET=

   # 平台對外的網址（第 4 步的公開主機名稱），結尾不用斜線
   APP_BASE_URL=https://lift.example.com
   ```

3. **`ADMIN_PASSWORD` 只在第一次建立系統管理員時生效**：資料庫裡已經有系統管理員時，改 `.env` 不會更新它的密碼，平台目前也沒有改密碼的功能。主工作區**已經啟動過**（系統管理員已經用預設密碼建好了）的話，要清掉資料庫重建：

   ```sh
   docker compose down -v   # ⚠️ 會刪掉資料庫 volume：所有使用者、自走車、預約、報修等開發資料都會清空
   ```

4. 重新建立容器，讓新的環境變數生效：

   ```sh
   docker compose up -d
   docker compose logs -f app   # 看到 Ready 就可以 Ctrl-C
   ```

   `DEV_MODE=false` 時，平台啟動會檢查：`SESSION_SECRET` 還是預設值，或系統管理員的密碼還是 `admin-dev-password`，就**拒絕啟動**，log 裡會寫 `[bootstrap] 開發模式已關閉，但仍在用公開的預設值，拒絕啟動` 和每一項的修法。照著改好再 `docker compose up -d`。

5. 確認開發模式已經關掉，**兩個都回 404 才繼續下一步**：

   ```sh
   # 3000 是主工作區的 APP_HOST_PORT
   curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/dev/login   # 404
   curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/dev/line    # 404
   ```

- 系統管理員改用新的 `ADMIN_PASSWORD` 登入（帳號是 `ADMIN_USERNAME`，預設 `admin`）。
- 要改回模擬器：在 `.env` 拿掉 `DEV_MODE=false`（或設成 `true`）再 `docker compose up -d`。**開著 tunnel 時不要這樣做**，先停掉 cloudflared。
- 呼叫 LINE 失敗（例如 token 錯誤的 401、LINE 的 5xx、10 秒逾時）時，錯誤會記在平台的 log（`docker compose logs -f app`，找 `[line]`），webhook 仍回應 200，LINE 不會一直重送。
- LINE 的值（第 1、2 步）晚一點填也可以，填了之後再 `docker compose up -d` 就好。

## 4. 本機的 cloudflared

**先做完第 3 步**（`/dev/login` 回 404）再啟動 cloudflared。

cloudflared 直接在本機執行，**不放進 docker compose**（避免每個 worktree 都起一個 connector、請求被分散）。

```sh
brew install cloudflared
```

### 4A. 固定網域（建議）

1. 到 [Cloudflare Zero Trust](https://one.dash.cloudflare.com/) →「Networks」→「Tunnels」（新版後台是「Networks」→「Connectors」→「Cloudflare Tunnels」）→「Create a tunnel」→ 選「Cloudflared」→ 取一個名字（例如 `haijie-lift-dev`）。
2. 安裝步驟的畫面會顯示一行含有 token 的指令（`cloudflared service install <TOKEN>` 之類），**只複製 token**，不用照它安裝成系統服務。
3. 下一步設定公開主機名稱（Public hostname／Published application route）：
   - Subdomain：`lift`，Domain：你在 Cloudflare 上的網域 → 合起來就是範例裡的 `lift.example.com`。
   - Service：Type `HTTP`，URL `localhost:3000`（主工作區的 `APP_HOST_PORT`；有改過就換成那個埠）。
4. 在主工作區的終端機啟動（token 不要寫進 repo 裡的任何檔案；用 `read -s` 輸入可以不留在 shell 歷史）：

   ```sh
   read -s TUNNEL_TOKEN && export TUNNEL_TOKEN
   cloudflared tunnel run --token "$TUNNEL_TOKEN"
   ```

   之後每次要用手機測試時，平台和這個指令都要在跑。

### 4B. 臨時網址（不用網域，但每次都會變）

```sh
cloudflared tunnel --url http://localhost:3000
```

畫面上會印出一個 `https://<隨機字>.trycloudflare.com` 的網址，把它當成下面的 `lift.example.com` 使用。每次重新啟動網址都會變，變了就要重做：`.env` 的 `APP_BASE_URL`（並 `docker compose up -d`）、Messaging API 的 webhook URL、LINE Login 的 callback URL、`npm run line:rich-menu`。只適合臨時試一下。

### 確認連得到

```sh
curl -i -X POST https://lift.example.com/api/line/webhook
```

- `401`：連到了（沒有簽章所以被拒絕，這是對的）。
- `503`：連到了，但平台沒有讀到 `LINE_CHANNEL_SECRET`，檢查第 3 步的 `.env`。
- `502`／`530` 或連不上：cloudflared 沒在跑、公開主機名稱指到的埠不對，或平台因為第 3 步的檢查拒絕啟動（看 `docker compose logs app`）。

也從外面確認開發模式是關的：`curl -s -o /dev/null -w "%{http_code}\n" https://lift.example.com/dev/login` 要回 `404`。不是 404 就立刻停掉 cloudflared（Ctrl-C），回到第 3 步。

## 5. 設定 webhook，關掉自動回應

1. LINE Developers Console → Messaging API channel →「Messaging API」分頁 →「Webhook settings」：
   - Webhook URL：`https://lift.example.com/api/line/webhook` → Update。
   - 按「**Verify**」→ 顯示 **Success** 就是 webhook 驗證成功（驗證請求沒有事件，平台只檢查簽章、回應 200）。失敗時先照第 4 步的 `curl` 檢查。
   - 打開「**Use webhook**」。
2. 同一頁的「Auto-reply messages」和「Greeting messages」旁邊的「Edit」會開到 Official Account Manager 的「回應設定」：
   - **Webhook**：開啟。
   - **自動回應訊息**：關閉（不然每則訊息都會多一個罐頭回覆）。
   - **加入好友的歡迎訊息**：關閉（加好友時平台自己會請他回覆名字）。

## 6. 建立圖文選單

在主工作區執行（讀 `.env` 的 `LINE_CHANNEL_ACCESS_TOKEN` 和 `APP_BASE_URL`）：

```sh
npm run line:rich-menu
```

- 會建立 4 格的圖文選單（預約自走車、我的預約、報修、開啟平台）、上傳 `assets/line/rich-menu.png`、設為預設選單，再刪掉同名的舊選單；重複執行只會留下最新的一個。
- 「開啟平台」開的是 `APP_BASE_URL`，所以**改了 `APP_BASE_URL` 就要重新執行**。
- 手機上的選單有時要重新開聊天室才會換成新的。
- 成功時印出 `完成：預設圖文選單是 richmenu-...`；失敗時印出 LINE 的錯誤（例如 `HTTP 401` 是 token 錯了）。

## 7. 手機驗收清單

照 issue #10 的驗收條件，一項一項確認：

- [ ] 公開之前已經關掉開發模式、換掉預設值：`https://lift.example.com/dev/login` 和 `/dev/line` 回 404，用 `admin` / `admin-dev-password` 無法登入。
- [ ] 依第 4 步在本機啟動 cloudflared 後，`curl -i -X POST https://lift.example.com/api/line/webhook` 回應 401（webhook 可以從網路上連到）。
- [ ] LINE 後台的 webhook「Verify」顯示 Success。
- [ ] 用手機掃 QR code 加好友，依序回覆名字、電話、選工種；平台的使用者頁出現一位**待啟用**的使用者。
- [ ] 管理者（或系統管理員）在平台啟用他之後，手機收到「你現在可以預約了」的推播（附平台連結）。
- [ ] 手機上用圖文選單「預約自走車」選日期、廠區、車，完成預約；「我的預約」看得到；按「取消」並確認後取消成功。
- [ ] 從平台帶入預約（iPhone 和 Android 都要試）：從圖文選單「開啟平台」，在「可預約的自走車」選日期和廠區，按「預約」→「到 LINE 預約」，回到官方帳號的聊天室，而且輸入框已填好預約文字；按傳送後，官方帳號直接問「要加備註嗎？」，完成後「我的預約」看得到。
- [ ] 管理者在平台把一筆預約改派到另一台車，手機收到改派的推播。
- [ ] 圖文選單的「報修」可以走完報修流程，「開啟平台」開啟平台。
- [ ] 手機上用 LINE Login 登入平台（已啟用的人看得到對應的頁面）。
- [ ] Channel secret、Channel access token、LINE Login 的 secret、Tunnel token 都沒有被 commit：在 repo 裡執行 `git status` 看不到 `.env`，`git log -p` 和 `git grep` 找不到這些值。
