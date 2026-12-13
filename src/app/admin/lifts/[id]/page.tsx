import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/auth/session";
import { app } from "@/server/app";
import { EditLiftForm } from "../lift-forms";

export const dynamic = "force-dynamic";

export default async function EditLiftPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const lift = await app().rules.queries.findLift(id);
  if (!lift) notFound();
  return (
    <>
      <p>
        <Link href="/admin/lifts">← 自走車列表</Link>
      </p>
      <h1>編輯自走車 {lift.code}</h1>
      <EditLiftForm lift={lift} />
    </>
  );
}
