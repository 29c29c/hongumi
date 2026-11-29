// Only labels supplied by the source; never infer genres from titles or reviews.
export function normaliseTags(...values: unknown[]): string[] {
  const labels = new Map<string, string>();
  function visit(value: unknown, depth = 0) {
    if (depth > 5 || labels.size >= 30) return;
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 100)) visit(item, depth + 1);
      return;
    }
    if (value && typeof value === "object") {
      const obj = value as Record<string, unknown>;
      for (const key of [
        "name",
        "Name",
        "tag_name",
        "tagName",
        "category_name",
        "categoryName",
        "title",
      ])
        if (typeof obj[key] === "string") {
          visit(obj[key], depth + 1);
          return;
        }
      return;
    }
    if (typeof value !== "string" || value.length > 20000) return;
    const text = value.trim();
    if (text.startsWith("[") || text.startsWith("{")) {
      try {
        visit(JSON.parse(text), depth + 1);
      } catch {
        /* Malformed source JSON is not a label. */
      }
      return;
    }
    for (const part of text.split(/[,，;；|、\n]/)) {
      const label = part.normalize("NFKC").trim();
      if (
        !label ||
        label.length > 60 ||
        /^\d+$/.test(label) ||
        /[<>\u0000-\u001f]/.test(label) ||
        /^https?:/i.test(label)
      )
        continue;
      if (labels.size < 30 && !labels.has(label.toLowerCase()))
        labels.set(label.toLowerCase(), label);
    }
  }
  values.forEach((value) => visit(value));
  return [...labels.values()];
}
export function selectedTag(value: unknown) {
  return typeof value === "string"
    ? value.normalize("NFKC").trim().slice(0, 60)
    : "";
}
