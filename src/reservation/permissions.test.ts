import { describe, expect, it } from "vitest";
import { can, canAssignRole, canManageUser, canUsePlatform, effectiveRole, type Operator, type Permission } from "./permissions";
import type { ActorRole, Channel, UserStatus } from "./types";

function op(role: ActorRole, channel: Channel = "platform", status: UserStatus | null = "active", userId: number | null = 1): Operator {
  return role === "system_admin" ? { role, channel, status: null, userId: null } : { role, channel, status, userId };
}

const PERMISSIONS: Permission[] = ["platform.view", "platform.manage", "sites.manage", "roles.assign", "lifts.correct_serial"];

/** docs/spec.md 2.1 權限表的平台欄位 */
const TABLE: Record<ActorRole, Record<Permission, boolean>> = {
  user: { "platform.view": true, "platform.manage": false, "sites.manage": false, "roles.assign": false, "lifts.correct_serial": false },
  manager: { "platform.view": true, "platform.manage": true, "sites.manage": false, "roles.assign": false, "lifts.correct_serial": false },
  super_manager: { "platform.view": true, "platform.manage": true, "sites.manage": true, "roles.assign": true, "lifts.correct_serial": true },
  system_admin: { "platform.view": true, "platform.manage": true, "sites.manage": true, "roles.assign": true, "lifts.correct_serial": true },
};

describe("權限表（平台）", () => {
  for (const role of Object.keys(TABLE) as ActorRole[]) {
    it(`${role} 的平台權限符合權限表`, () => {
      const actual = Object.fromEntries(PERMISSIONS.map((p) => [p, can(op(role), p)]));
      expect(actual).toEqual(TABLE[role]);
    });
  }

  it("系統管理員的權限和最高管理者相同", () => {
    for (const p of PERMISSIONS) expect(can(op("system_admin"), p)).toBe(can(op("super_manager"), p));
  });
});

describe("聊天室一律套用使用者規則", () => {
  it("任何角色在聊天室裡都是使用者，沒有平台權限", () => {
    for (const role of ["user", "manager", "super_manager", "system_admin"] as const) {
      expect(effectiveRole(op(role, "chat"))).toBe("user");
      for (const p of PERMISSIONS) expect(can(op(role, "chat"), p)).toBe(false);
    }
  });

  it("管理者在平台上才是管理者", () => {
    expect(effectiveRole(op("manager", "platform"))).toBe("manager");
  });
});

describe("只有已啟用的人能使用平台", () => {
  it("待啟用、已停用的人沒有任何平台權限，角色再高也一樣", () => {
    for (const status of ["pending", "disabled"] as const) {
      for (const role of ["user", "manager", "super_manager"] as const) {
        expect(canUsePlatform(op(role, "platform", status))).toBe(false);
        for (const p of PERMISSIONS) expect(can(op(role, "platform", status), p)).toBe(false);
      }
    }
  });

  it("已啟用的使用者和系統管理員可以使用平台", () => {
    expect(canUsePlatform(op("user"))).toBe(true);
    expect(canUsePlatform(op("system_admin"))).toBe(true);
  });
});

describe("管理人員", () => {
  it("管理者只能處理角色為使用者的人", () => {
    expect(canManageUser(op("manager"), { role: "user" })).toBe(true);
    expect(canManageUser(op("manager"), { role: "manager" })).toBe(false);
    expect(canManageUser(op("manager"), { role: "super_manager" })).toBe(false);
  });

  it("最高管理者和系統管理員可以處理所有人", () => {
    for (const role of ["super_manager", "system_admin"] as const) {
      for (const target of ["user", "manager", "super_manager"] as const) {
        expect(canManageUser(op(role), { role: target })).toBe(true);
      }
    }
  });

  it("使用者不能處理任何人", () => {
    expect(canManageUser(op("user"), { role: "user" })).toBe(false);
  });
});

describe("調整角色", () => {
  it("最高管理者可以調整其他人的角色，不能改自己的", () => {
    expect(canAssignRole(op("super_manager", "platform", "active", 1), { id: 2 })).toBe(true);
    expect(canAssignRole(op("super_manager", "platform", "active", 1), { id: 1 })).toBe(false);
  });

  it("系統管理員可以調整任何使用者的角色", () => {
    expect(canAssignRole(op("system_admin"), { id: 1 })).toBe(true);
  });

  it("管理者和使用者不能調整角色", () => {
    expect(canAssignRole(op("manager", "platform", "active", 1), { id: 2 })).toBe(false);
    expect(canAssignRole(op("user", "platform", "active", 1), { id: 2 })).toBe(false);
  });

  it("在聊天室或帳號停用時不能調整角色", () => {
    expect(canAssignRole(op("super_manager", "chat", "active", 1), { id: 2 })).toBe(false);
    expect(canAssignRole(op("super_manager", "platform", "disabled", 1), { id: 2 })).toBe(false);
  });
});
