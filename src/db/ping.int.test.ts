import { createServer, type Server, type Socket } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pingDatabase } from "./ping";
import { createPool } from "./pool";
import { openTestDatabase } from "./test-database";

const db = openTestDatabase();

beforeAll(() => db.reset());
afterAll(() => db.close());

/** 接受連線但永遠不回應的 TCP 伺服器：模擬資料庫卡住 */
async function blackHole(): Promise<{ server: Server; port: number; sockets: Socket[] }> {
  const sockets: Socket[] = [];
  const server = createServer((socket) => sockets.push(socket));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("沒有取得埠號");
  return { server, port: address.port, sockets };
}

describe("資料庫檢查", () => {
  it("資料庫正常：查詢成功", async () => {
    await expect(pingDatabase(db.pool)).resolves.toBeUndefined();
  });

  it("資料庫連不上：丟出錯誤", async () => {
    // 沒有服務在聽的埠號
    const pool = createPool("mysql://haijie:haijie@127.0.0.1:1/haijie_test");
    try {
      await expect(pingDatabase(pool)).rejects.toThrow();
    } finally {
      await pool.end();
    }
  });

  it("資料庫沒有回應：超過逾時（預設 2 秒）就丟出錯誤，不會一直等", async () => {
    const { server, port, sockets } = await blackHole();
    const pool = createPool(`mysql://haijie:haijie@127.0.0.1:${port}/haijie_test`);
    try {
      const started = Date.now();
      await expect(pingDatabase(pool)).rejects.toThrow("逾時");
      expect(Date.now() - started).toBeGreaterThanOrEqual(1_900);
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      // 卡住的連線要等 socket 關掉才會結束；先關掉假伺服器的連線，再等連線池收掉
      for (const socket of sockets) socket.destroy();
      server.close();
      await pool.end().catch(() => {});
    }
  });
});
