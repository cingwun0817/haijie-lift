"use client";

import { useActionState } from "react";
import { loginAction, type LoginState } from "./actions";

export function LoginForm() {
  const [state, action, pending] = useActionState<LoginState, FormData>(loginAction, { error: null });
  return (
    <form action={action} className="stack">
      <label>
        帳號
        <input name="username" autoComplete="username" required />
      </label>
      <label>
        密碼
        <input name="password" type="password" autoComplete="current-password" required />
      </label>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      <button className="primary" disabled={pending}>
        登入
      </button>
    </form>
  );
}
