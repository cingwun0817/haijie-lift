import type { LiftStatus } from "@/reservation/types";

export const LIFT_STATUS_LABEL: Record<LiftStatus, string> = {
  available: "可預約",
  maintenance: "維修中",
  retired: "已除役",
};
