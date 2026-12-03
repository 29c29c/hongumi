"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
export default function SyncRefresh() {
  const router = useRouter();
  useEffect(() => {
    // Stop polling an abandoned/failed worker; manual reload still works.
    const until = Date.now() + 120000;
    const timer = setInterval(() => {
      if (Date.now() >= until) clearInterval(timer);
      else if (document.visibilityState === "visible") router.refresh();
    }, 3000);
    return () => clearInterval(timer);
  }, [router]);
  return null;
}
