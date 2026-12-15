import type { Pool, PoolConnection } from "mysql2/promise";
import { describe, expect, it } from "vitest";
import { createMariaDbStore } from "./mariadb-store";

/** 只記錄交易流程的假連線；commit／rollback 依 script 丟出錯誤 */
function fakeConnection(script: { commit?: Error; rollback?: Error }) {
  const log: string[] = [];
  const conn = {
    async beginTransaction() {
      log.push("begin");
    },
    async commit() {
      log.push("commit");
      if (script.commit) throw script.commit;
    },
    async rollback() {
      log.push("rollback");
      if (script.rollback) throw script.rollback;
    },
    release: () => log.push("release"),
    destroy: () => log.push("destroy"),
  };
  return { conn: conn as unknown as PoolConnection, log };
}

function fakePool(connections: ReturnType<typeof fakeConnection>[]): Pool {
  const queue = [...connections];
  return { getConnection: async () => queue.shift()!.conn } as unknown as Pool;
}

const deadlock = Object.assign(new Error("Deadlock found"), { errno: 1213, code: "ER_LOCK_DEADLOCK" });

describe("MariaDB 版交易", () => {
  it("死結後撤回也失敗：丟掉那條連線，仍依原本的死結重試", async () => {
    const first = fakeConnection({ commit: deadlock, rollback: new Error("Connection lost") });
    const second = fakeConnection({});
    const store = createMariaDbStore(fakePool([first, second]));

    await expect(store.transaction(async () => "done")).resolves.toBe("done");

    expect(first.log).toEqual(["begin", "commit", "rollback", "destroy"]);
    expect(second.log).toEqual(["begin", "commit", "release"]);
  });

  it("重試次數設成 0 時不重試，丟出死結", async () => {
    const first = fakeConnection({ commit: deadlock });
    const store = createMariaDbStore(fakePool([first]), { transactionRetries: 0 });

    await expect(store.transaction(async () => "done")).rejects.toBe(deadlock);

    expect(first.log).toEqual(["begin", "commit", "rollback", "release"]);
  });
});
