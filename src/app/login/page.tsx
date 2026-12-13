import { redirect } from "next/navigation";
import { getAdminSession } from "@/auth/session";
import { LoginCard } from "./login-card";

export default async function LoginPage() {
  if (await getAdminSession()) redirect("/admin/lifts");
  return <LoginCard isDev={process.env.NODE_ENV !== "production"} />;
}
