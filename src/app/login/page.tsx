import { redirect } from "next/navigation";
import { getAdminSession } from "@/auth/session";
import { LoginForm } from "./login-form";

export default async function LoginPage() {
  if (await getAdminSession()) redirect("/admin/lifts");
  return (
    <main>
      <h1>管理者登入</h1>
      <LoginForm />
    </main>
  );
}
