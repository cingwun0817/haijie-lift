import Link from "next/link";
import { requireAdmin } from "@/auth/session";
import { app } from "@/server/app";
import { CreateLiftForm } from "./lift-forms";
import { LIFT_STATUS_LABEL } from "./status";

export const dynamic = "force-dynamic";

export default async function LiftsPage() {
  await requireAdmin();
  const lifts = await app().rules.queries.listLifts();
  return (
    <>
      <h1>自走車</h1>
      {lifts.length === 0 ? (
        <p className="muted">還沒有自走車。</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>編號</th>
              <th>名稱或描述</th>
              <th>狀態</th>
              <th>備註</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {lifts.map((lift) => (
              <tr key={lift.id}>
                <td>{lift.code}</td>
                <td>{lift.name}</td>
                <td>{LIFT_STATUS_LABEL[lift.status]}</td>
                <td style={{ whiteSpace: "pre-wrap" }}>{lift.note}</td>
                <td>
                  <Link href={`/admin/lifts/${lift.id}`}>編輯</Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h2>新增自走車</h2>
      <CreateLiftForm />
    </>
  );
}
