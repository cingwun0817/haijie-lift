import type { Admin, Store } from "@/reservation/store";
import { hashPassword, verifyPassword } from "./password";

/**
 * 第一次啟動時，依環境變數建立管理者帳號。已經有管理者就不動（v1 只有一位）。
 * 之後修改環境變數的密碼不會覆蓋資料庫中的密碼。
 */
export async function ensureAdmin(store: Store, username: string, password: string): Promise<"created" | "exists"> {
  if ((await store.admins.count()) > 0) return "exists";
  await store.admins.insert({ username, passwordHash: await hashPassword(password) });
  return "created";
}

// 帳號不存在時仍做一次雜湊比對，讓回應時間不會透露帳號是否存在
const DUMMY_HASH = hashPassword("dummy-password-for-timing");

/** 帳號密碼正確時回傳管理者，否則回傳 null。 */
export async function verifyAdminLogin(store: Store, username: string, password: string): Promise<Admin | null> {
  const admin = await store.admins.findByUsername(username);
  const ok = await verifyPassword(password, admin?.passwordHash ?? (await DUMMY_HASH));
  return admin && ok ? admin : null;
}
