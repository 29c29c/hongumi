import { createHash } from 'node:crypto';

// This matches the website's coverKey. Never fetch a URL supplied by a row.
export function archiveId(cover) {
  if (typeof cover !== 'string') return null;
  if (/^https:\/\//i.test(cover)) return createHash('sha256').update(cover).digest('hex');
  return /^\/api\/covers\/([0-9a-f]{64})(?:\?local=1)?$/.exec(cover)?.[1] || null;
}

async function readLimited(res, limit) {
  if (Number(res.headers.get('content-length')) > limit || !res.body) {
    await res.body?.cancel();
    throw new Error('网站响应为空或过大');
  }
  const reader = res.body.getReader(); let bytes = 0; const chunks = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > limit) { await reader.cancel(); throw new Error('网站响应过大'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export function websiteOrigin(value) {
  let u;
  try { u = new URL(value); } catch { throw new Error('请输入完整的网站地址'); }
  if (u.username || u.password || u.search || u.hash || !['', '/'].includes(u.pathname)) throw new Error('网站地址只能包含协议、域名和端口');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)))
    throw new Error('远程网站必须使用 HTTPS');
  return u.origin;
}
export class Website {
  constructor(origin, request = fetch) { this.origin = websiteOrigin(origin); this.request = request; this.cookie = ''; }
  async call(route, body) {
    let res;
    try {
      res = await this.request(this.origin + route, { method: body ? 'POST' : 'GET', redirect: 'error',
        headers: { Accept: 'application/json', ...(this.cookie ? { Cookie: this.cookie } : {}),
          ...(body ? { Origin: this.origin, 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
    } catch { throw new Error('网站连接失败，请检查地址、网络及 HTTPS 证书'); }
    const bytes = await readLimited(res, 2 * 1024 * 1024);
    let data;
    try { data = JSON.parse(bytes.toString()); } catch { throw new Error('网站未返回有效 JSON，请检查网站版本和地址'); }
    if (!res.ok) { const err = new Error(res.status === 401 ? '网站登录已失效，请重新登录' :
      res.status === 404 ? '网站未部署下载器接口，请先更新网站' : String(data.error || '网站请求失败').slice(0, 180)); err.status = res.status; throw err; }
    if (route === '/api/login') {
      const token = res.headers.getSetCookie().find(v => v.startsWith('hongumi_session='))?.split(';')[0];
      if (!token || !/^hongumi_session=[a-f0-9]{64}$/.test(token)) throw new Error('网站未返回可用登录会话');
      this.cookie = token;
    }
    return data;
  }
  async login(email, password) {
    await this.call('/api/login', { email, password });
    const user = await this.call('/api/download/me');
    if (typeof user.id !== 'string' || typeof user.username !== 'string') throw new Error('网站账号响应不兼容');
    return user;
  }
  async cover(value, signal) {
    const key = archiveId(value);
    if (!key) return null;
    const response = await this.request(this.origin + '/api/covers/' + key + '?local=1', {
      headers: { Accept: 'image/*' }, redirect: 'error', cache: 'no-store',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
    });
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!response.ok || !/^image\/(jpeg|png|webp|gif|avif)$/.test(mime)) {
      await response.body?.cancel();
      return null;
    }
    const bytes = await readLimited(response, 5 * 1024 * 1024);
    return bytes.length ? { mime, bytes } : null;
  }
  async collections() {
    const rows = new Map(), seen = new Set(); let cursor = null;
    do {
      const page = await this.call('/api/download/collections?limit=100' + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''));
      if (!Array.isArray(page.items) || page.items.length > 100 ||
        !(page.nextCursor === null || typeof page.nextCursor === 'string')) throw new Error('收藏列表响应不兼容');
      for (const item of page.items) {
        if (typeof item.id !== 'string' || typeof item.sourceId !== 'string' || !/^[\w-]{1,160}$/.test(item.sourceId) ||
          typeof item.title !== 'string' || typeof item.collectedAt !== 'string' || !Number.isFinite(Date.parse(item.collectedAt)) ||
          !Number.isSafeInteger(item.episodeCount) || item.episodeCount < 0) throw new Error('收藏条目数据不完整');
        rows.set(item.id, item);
      }
      cursor = page.nextCursor;
      if (cursor && (seen.has(cursor) || seen.size > 10000)) throw new Error('收藏分页异常，未替换旧列表');
      if (cursor) seen.add(cursor);
    } while (cursor);
    return [...rows.values()].sort((a, b) => Date.parse(b.collectedAt) - Date.parse(a.collectedAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  async episodes(seasonId, sourceId) {
    const data = await this.call('/api/download/episodes?seasonId=' + encodeURIComponent(seasonId));
    if (data.sourceId !== sourceId || !Array.isArray(data.episodes) || !data.episodes.length ||
      data.episodes.length < data.episodeCount || data.episodes.some((ep, index) => typeof ep.vid !== 'string' ||
        !/^\d{10,30}$/.test(ep.vid) || ep.number !== index + 1) || new Set(data.episodes.map(ep => ep.vid)).size !== data.episodes.length)
      throw new Error('本站分集资料不完整，请在网站更新该短剧资料后重试');
    return data.episodes;
  }
}
