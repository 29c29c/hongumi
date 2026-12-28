"use client";
import { useActionState, useEffect, useId, useRef, useState } from "react";
import type { WatchStatus } from "@prisma/client";
import { submit } from "@/app/actions";
import { statuses } from "@/lib/rules";
import { readingStatuses } from "@/lib/fanqie-rules";
export default function QuickCollection({
  type,
  id,
  title,
  status,
  isPrivate,
  saveAction = submit,
}: {
  type: "season" | "novel";
  id: string;
  title: string;
  status?: WatchStatus;
  isPrivate: boolean;
  saveAction?: typeof submit;
}) {
  const [state, action, pending] = useActionState(saveAction, {}),
    [open, setOpen] = useState(false),
    [up, setUp] = useState(false);
  const root = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    menuId = useId();
  const labels = type === "novel" ? readingStatuses : statuses;
  function show() {
    const rect = trigger.current?.getBoundingClientRect();
    setUp(!!rect && innerHeight - rect.bottom < 210 && rect.top > 210);
    setOpen(true);
  }
  useEffect(() => {
    if (state.message || state.error) setOpen(false);
  }, [state]);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  return (
    <div
      className={`quick-collect ${up ? "opens-up" : ""}`}
      ref={root}
      onMouseEnter={() => {
        if (matchMedia("(hover: hover)").matches) show();
      }}
      onMouseLeave={() => {
        if (matchMedia("(hover: hover)").matches) setOpen(false);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        className={`quick-collect-trigger ${status ? "is-collected" : ""}`}
        aria-label={`${title}：${status ? labels[status] : "收藏"}`}
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => (open ? setOpen(false) : show())}
      >
        {status ? labels[status] : "收藏"} <span aria-hidden="true">▾</span>
      </button>
      <div className="quick-collect-menu" id={menuId} hidden={!open}>
        <form action={action} aria-label={`${title}的快捷收藏`}>
          <input
            type="hidden"
            name="_command"
            value={
              type === "novel" ? "novel.collection.status" : "collection.status"
            }
          />
          <input
            type="hidden"
            name={type === "novel" ? "novelId" : "seasonId"}
            value={id}
          />
          <fieldset disabled={pending} aria-busy={pending}>
            {(
              ["WISH", "DOING", "DONE", "ON_HOLD", "DROPPED"] as WatchStatus[]
            ).map((key) => (
              <button
                key={key}
                type="submit"
                name="status"
                value={key}
                aria-pressed={status === key}
              >
                <span>{labels[key]}</span>
                {status === key ? <span aria-hidden="true">✓</span> : null}
              </button>
            ))}
          </fieldset>
        </form>
        {isPrivate ? <small>沿用私密收藏设置</small> : null}
      </div>
      {pending ? <small role="status">保存中…</small> : null}
      {state.error ? (
        <small className="error" role="alert">
          {state.error}
        </small>
      ) : null}
      {state.message && !pending ? (
        <span className="sr-only" role="status">
          {state.message}
        </span>
      ) : null}
    </div>
  );
}
