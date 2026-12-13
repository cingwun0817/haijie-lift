import { createMemoryStore } from "./memory-store";
import { describeStoreContract } from "./store.contract";

describeStoreContract("記憶體版", async () => createMemoryStore());
