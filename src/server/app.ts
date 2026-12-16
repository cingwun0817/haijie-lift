import "server-only";
import type { Pool } from "mysql2/promise";
import { pingDatabase } from "@/db/ping";
import { createPool } from "@/db/pool";
import { createHealthCheck, type HealthCheck } from "@/health/health";
import { createLineAdapter, type LineAdapter } from "@/line/adapter";
import { platformUrl } from "@/lib/app-url";
import { createRecordingLineClient, type LineClient, type RecordingLineClient } from "@/line/client";
import { chooseLineClient } from "@/line/client-choice";
import { createMessagingApiClient } from "@/line/messaging-api";
import { createMemoryRepairDrafts, type RepairDrafts } from "@/line/repair-drafts";
import { createLineSimulator, type LineSimulator } from "@/line/simulator";
import { createMariaDbStore } from "@/reservation/mariadb-store";
import { createReservationRules, type ReservationRules } from "@/reservation/rules";
import type { Store } from "@/reservation/store";

type App = {
  pool: Pool;
  store: Store;
  rules: ReservationRules;
  line: LineAdapter;
  /** 只有開發模式才有 */
  simulator: LineSimulator | null;
  health: HealthCheck;
};

/** 非開發模式又沒有設定 LINE_CHANNEL_ACCESS_TOKEN 時使用：送出時丟出錯誤，由轉接層記錄下來。 */
const unconfiguredLineClient: LineClient = {
  async reply() {
    throw new Error("LINE 客戶端尚未設定：請設定 LINE_CHANNEL_ACCESS_TOKEN");
  },
  async push() {
    throw new Error("LINE 客戶端尚未設定：請設定 LINE_CHANNEL_ACCESS_TOKEN");
  },
};

// 開發模式的熱重載會重新執行模組。連線池、LINE 客戶端（假客戶端記錄的訊息）、模擬器的身分和報修到一半的狀態要跨過熱重載保留，
// 掛在 globalThis；規則模組和轉接層則每次重新建立，才會用到最新的程式碼。
type Persistent = {
  pool: Pool;
  simulator: LineSimulator | null;
  /** 回覆和推播送到哪裡，見 lineClient() */
  lineClient: LineClient;
  repairDrafts: RepairDrafts;
  /** LINE 檢查結果的快取在裡面，跨過熱重載保留；所以開發時改了 src/health/health.ts 要重新啟動才會生效 */
  health: HealthCheck;
};
const globalForApp = globalThis as unknown as { __haijiePersistent?: Persistent };
let instance: App | undefined;

/**
 * 開發模式：回覆和推播都送到記錄用的假客戶端（recording），給模擬器頁面顯示；
 * 非開發模式且設定了 access token：真正的 Messaging API。
 */
function lineClient(): { client: LineClient; recording: RecordingLineClient | null } {
  const choice = chooseLineClient();
  switch (choice.kind) {
    case "recording": {
      const recording = createRecordingLineClient();
      return { client: recording, recording };
    }
    case "messaging-api":
      return { client: createMessagingApiClient({ accessToken: choice.accessToken }), recording: null };
    case "unconfigured":
      return { client: unconfiguredLineClient, recording: null };
  }
}

function persistent(): Persistent {
  if (!globalForApp.__haijiePersistent) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL 必須設定");
    const { client, recording } = lineClient();
    const simulator = recording
      ? createLineSimulator({
          // 透過 app() 取得目前的轉接層，熱重載之後也會用到最新的程式碼
          adapter: { handleEvent: (event) => app().line.handleEvent(event) },
          client: recording,
          now: () => new Date(),
        })
      : null;
    const pool = createPool(url);
    const health = createHealthCheck({
      env: process.env,
      // 部署時由環境變數 APP_VERSION 指定；沒有時用 next build 時寫入的 git commit（見 next.config.ts）
      version: process.env.APP_VERSION || process.env.BUILD_GIT_COMMIT || null,
      now: () => new Date(),
      uptimeSeconds: () => process.uptime(),
      pingDatabase: () => pingDatabase(pool),
    });
    globalForApp.__haijiePersistent = { pool, simulator, lineClient: client, repairDrafts: createMemoryRepairDrafts(), health };
  }
  return globalForApp.__haijiePersistent;
}

/** 應用程式共用的儲存、預約規則模組（MariaDB 版）和 LINE 轉接層。 */
export function app(): App {
  if (!instance) {
    const { pool, simulator, lineClient: client, repairDrafts, health } = persistent();
    const store = createMariaDbStore(pool);
    const rules = createReservationRules(store);
    const line = createLineAdapter({
      rules,
      client,
      channelSecret: process.env.LINE_CHANNEL_SECRET ?? "",
      now: () => new Date(),
      repairDrafts,
      platformUrl: platformUrl(),
    });
    instance = { pool, store, rules, line, simulator, health };
  }
  return instance;
}
