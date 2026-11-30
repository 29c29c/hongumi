// Read-only production diagnosis. Run inside the existing container, without
// rebuilding it: docker compose exec -T web node --input-type=module < scripts/probe-search.mjs
import { lookup } from "node:dns/promises";

const query = process.env.SEARCH_PROBE_QUERY || "心跳比我更早认出你之雾港余温";
const base = process.env.HONGGUO_WEB_URL || "https://hongguoduanju.com";
const url = new URL("/api/search/result", base);
url.searchParams.set("query", query);
console.log(JSON.stringify({
  node: process.version, query, officialHost: url.hostname,
  officialOverride: Boolean(process.env.HONGGUO_WEB_URL),
  proxyConfigured: Boolean(process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy),
  nodeUsesEnvProxy: process.env.NODE_USE_ENV_PROXY === "1",
}));
try { console.log(JSON.stringify({ dns: await lookup(url.hostname, { all: true }) })); }
catch (error) { console.log(JSON.stringify({ dnsError: error.code || error.message })); }

async function probe(name, headers) {
  const started = Date.now();
  try {
    const response = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(7000) });
    const body = await response.text();
    let data;
    try { data = JSON.parse(body); } catch { /* The rejection may be HTML. */ }
    console.log(JSON.stringify({
      name, status: response.status, ms: Date.now() - started,
      contentType: response.headers.get("content-type"),
      requestId: response.headers.get("x-tt-logid") || response.headers.get("x-request-id"),
      hasSearchList: Array.isArray(data?.searchList),
      items: data?.searchList?.slice(0, 12).map((cell) => ({
        id: cell.video_data?.series_id, title: cell.video_data?.series_title,
      })),
      // Only a short public response excerpt; never print request credentials.
      failure: !response.ok || !Array.isArray(data?.searchList) ? body.slice(0, 400) : undefined,
    }));
  } catch (error) {
    console.log(JSON.stringify({ name, ms: Date.now() - started, error: error.message, cause: error.cause?.code }));
  }
}
await probe("current-headers", { "User-Agent": "Mozilla/5.0", Referer: "https://hongguoduanju.com/search/" });
await probe("browser-headers", {
  "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Referer: "https://hongguoduanju.com/search/",
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "zh-CN,zh;q=0.9",
});
