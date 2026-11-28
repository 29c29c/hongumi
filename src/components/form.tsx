"use client";
import { useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { submit } from "@/app/actions";
export function Form({
  command,
  children,
  className = "",
  confirm,
}: {
  command: string;
  children: React.ReactNode;
  className?: string;
  confirm?: string;
}) {
  const [state, action, pending] = useActionState(submit, {});
  const router = useRouter();
  useEffect(() => {
    if (state.redirect) {
      router.push(state.redirect);
      router.refresh();
    }
  }, [state, router]);
  return (
    <form
      action={action}
      className={className}
      onSubmit={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
      <input type="hidden" name="_command" value={command} />
      <fieldset disabled={pending} aria-busy={pending}>
        {children}
      </fieldset>
      {pending ? (
        <span className="form-status" role="status">
          正在处理…
        </span>
      ) : null}
      {state.error ? (
        <p role="alert" className="error">
          {state.error}
        </p>
      ) : null}
      {state.message ? (
        <p role="status" className="success">
          {state.message}
        </p>
      ) : null}
      {state.invitation ? (
        <p className="invite-code">
          <code>{state.invitation}</code>
        </p>
      ) : null}
    </form>
  );
}
export function Hidden({
  name,
  value,
}: {
  name: string;
  value: string | number | boolean;
}) {
  return <input type="hidden" name={name} value={String(value)} />;
}
