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

function videoRow(video) {
  const detail = video?.video_detail;
  const id = detail?.series_id_str || video?.series_id || detail?.series_id;
  const title = detail?.series_title || video?.title;
  const count = Number(detail?.episode_cnt || video?.episode_cnt);
  if (typeof id !== "string" || !/^\d{8,24}$/.test(id) ||
      typeof title !== "string" || !title.trim() ||
      !Number.isSafeInteger(count) || count < 1 || count > 10000) return null;
  const conflicts = [video.series_id, detail?.series_id]
    .filter(value => value != null && value !== id);
  return {
    series_id: id, title: title.trim(), episode_cnt: count,
    ...(conflicts.length ? { conflicting_ids: conflicts.filter(value =>
      typeof value === "string" && /^\d{8,24}$/.test(value)) } : {}),
    first_vid: detail?.first_vid, series_status: detail?.series_status,
    cover: detail?.series_cover || video.cover || "",
    copyright: video.copyright || detail?.copyright || "",
    abstract: detail?.series_intro || video.series_intro || "",
  };
}

// Only video metadata can confirm a season. A matching book/group ID,
// highlighted title or preview vid on the surrounding card is insufficient.
function generalSearchMatch(raw, sid) {
  const tab = Array.isArray(raw?.search_tabs)
    && raw.search_tabs.find(t => Number(t?.tab_type) === 11);
  if (Number(raw?.code) !== 0 || !Array.isArray(tab?.data))
    throw new Error("红果未返回综合搜索结果");
  for (const cell of tab.data) {
    const [match] = searchItems(cell, card => {
      const video = card.video_data?.[0];
      if (!video?.series_id) return null;
      const row = videoRow(video);
      return row?.series_id === sid || row?.conflicting_ids?.includes(sid) ? row : null;
    });
    if (match) return match;
  }
}

function parseDramaTab(raw, offset) {
  const tab = Array.isArray(raw?.search_tabs)
    && raw.search_tabs.find(t => Number(t?.tab_type) === 29);
  if (Number(raw?.code) !== 0 || !Array.isArray(tab?.data))
    throw new Error("红果未返回剧集分类");
  const items = new Map();
  for (const cell of tab.data) {
    const videos = cell?.video_data;
    for (const video of Array.isArray(videos) ? videos : [videos]) {
      const row = videoRow(video);
      if (row) items.set(row.series_id, row);
    }
  }
  if (tab.data.length && !items.size) throw new Error("红果剧集数据格式异常");
  const more = tab.has_more === true;
  const nextOffset = Number(tab.next_offset);
  if (more && (!Number.isSafeInteger(nextOffset) || nextOffset <= offset))
    throw new Error("红果剧集游标未前进");
  const next = {};
  if (tab.passback) next.passback = String(tab.passback);
  if (tab.search_id) next.search_id = String(tab.search_id);
  return {
    page: { tab: "drama", results: [...items.values()], has_more: more, next_offset: more ? nextOffset : 0 },
    next,
  };
}
module.exports = { searchItems, sameSeasonTitle, parseDramaTab, generalSearchMatch };
