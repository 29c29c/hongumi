import { db } from "./db";

// A read-time override: never mutate per-collection privacy or stored content.
export const publicEvaluationUser = { privateEvaluations: false } as const;
export async function evaluationsHidden(ownerId: string, viewerId?: string) {
  if (ownerId === viewerId) return false;
  const owner = await db.user.findUnique({
    where: { id: ownerId },
    select: { privateEvaluations: true },
  });
  return owner?.privateEvaluations ?? true;
}
export function redactEvaluation<
  T extends { rating: number | null; comment: string },
>(item: T, hidden: boolean): T {
  return hidden ? { ...item, rating: null, comment: "" } : item;
}
