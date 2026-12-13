"use client";

import { useActionState } from "react";
import type { Lift } from "@/reservation/types";
import { createLiftAction, updateLiftAction, type LiftFormState } from "./actions";

const initial: LiftFormState = { error: null };

export function CreateLiftForm() {
  const [state, action, pending] = useActionState(createLiftAction, initial);
  return (
    // 新增成功後換一個 key，讓表單清空
    <form action={action} className="stack" key={state.savedAt ?? "new"}>
      <label>
        編號
        <input name="code" required maxLength={64} />
      </label>
      <label>
        名稱或描述
        <input name="name" required maxLength={255} />
      </label>
      <label>
        備註
        <textarea name="note" rows={2} />
      </label>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      <button className="primary" disabled={pending}>
        新增自走車
      </button>
    </form>
  );
}

export function EditLiftForm({ lift }: { lift: Lift }) {
  const [state, action, pending] = useActionState(updateLiftAction.bind(null, lift.id), initial);
  return (
    <form action={action} className="stack">
      <label>
        編號
        <input value={lift.code} disabled readOnly />
      </label>
      <label>
        名稱或描述
        <input name="name" defaultValue={lift.name} required maxLength={255} />
      </label>
      <label>
        備註
        <textarea name="note" rows={3} defaultValue={lift.note} />
      </label>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      <button className="primary" disabled={pending}>
        儲存
      </button>
    </form>
  );
}
