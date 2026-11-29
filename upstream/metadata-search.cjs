// Public metadata only. Expand the official series cards without treating a
// card/group ID (e.g. "117") or an episode vid as a drama ID.
function searchItems(cell, parseItem, depth = 0) {
  if (!cell || typeof cell !== "object" || depth > 4) return [];
  const out = [];
  const videos = Array.isArray(cell.video_data) ? cell.video_data : [cell.video_data];
  for (const video of videos) {
    if (!video || typeof video !== "object") continue;
    const id = video.series_id;
    if (typeof id !== "string" || !/^\d{8,24}$/.test(id)) continue;
    const item = parseItem({
      ...cell,
      book_id: id,
      video_data: [video],
      // Group highlight text can refer to another season.
      search_high_light: video.title ? { title: { text: video.title } } : cell.search_high_light,
    });
    if (item) out.push(item);
  }
  const fallbackId = cell.book_id ?? cell.search_result_id;
  if (!out.length && typeof fallbackId === "string" && /^\d{8,24}$/.test(fallbackId)) {
    const item = parseItem(cell);
    if (item) out.push(item);
  }
  for (const child of Array.isArray(cell.cell_data) ? cell.cell_data : [])
    out.push(...searchItems(child, parseItem, depth + 1));
  if (typeof cell.lynx_data === "string") {
    try { out.push(...searchItems(JSON.parse(cell.lynx_data), parseItem, depth + 1)); }
    catch { /* A malformed optional card must not hide ordinary results. */ }
  }
  return out;
}

function sameSeasonTitle(a, b, parseSeason, normalizeTitle) {
  const x = parseSeason(a), y = parseSeason(b);
  return normalizeTitle(x.base) === normalizeTitle(y.base) && x.season === y.season;
}
module.exports = { searchItems, sameSeasonTitle };
