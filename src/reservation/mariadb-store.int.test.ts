import { afterAll } from "vitest";
import { openTestDatabase } from "@/db/test-database";
import { createMariaDbStore } from "./mariadb-store";
import { describeStoreContract } from "./store.contract";

const db = openTestDatabase();

afterAll(() => db.close());

describeStoreContract("MariaDB 版", async () => {
  await db.reset();
  return createMariaDbStore(db.pool);
});
