import { redirect } from "next/navigation";
import { requireManager } from "@/auth/session";
import { can } from "@/reservation/permissions";
import { app } from "@/server/app";
import { SitesTable, type SiteRow } from "./sites-table";

export const dynamic = "force-dynamic";

/** 廠區管理：只有最高管理者和系統管理員能維護（規則模組的 sites.manage 權限） */
export default async function SitesPage() {
  const viewer = await requireManager();
  // 管理者看不到廠區管理，導回車況表（Server Action 也由規則模組再檢查一次）
  if (!can(viewer.operator, "sites.manage")) redirect("/admin");
  const { rules } = app();
  const [sites, lifts] = await Promise.all([rules.queries.listSites(), rules.queries.listLifts()]);
  const rows: SiteRow[] = sites.map((site) => {
    const inSite = lifts.filter((l) => l.siteId === site.id);
    return {
      ...site,
      activeSerialNumbers: inSite.filter((l) => l.status !== "retired").map((l) => l.serialNumber),
      retired: inSite.filter((l) => l.status === "retired").length,
    };
  });
  return <SitesTable sites={rows} />;
}
