// Empty upstream fields are not an instruction to erase an archived value.
export function preserveMetadata(old: unknown, incoming: unknown): Record<string, unknown> {
  const previous = old && typeof old === "object" && !Array.isArray(old) ? old as Record<string, unknown> : {};
  const result = { ...previous };
  if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) return result;
  for (const [key, value] of Object.entries(incoming)) {
    if (value == null || value === "" || Array.isArray(value) && !value.length) continue;
    result[key] = typeof value === "object" && !Array.isArray(value)
      ? preserveMetadata(previous[key], value) : value;
  }
  return result;
}
