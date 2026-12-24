import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { Store, inside } from './storage.mjs';
import { Website } from './website.mjs';
import { Engine } from './engine.mjs';
import { Queue } from './queue.mjs';
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

export async function startServer({ root = ROOT, port = 49621, engine = new Engine(root), websiteFactory = origin => new Website(origin), lock = true } = {}) {
  const store = new Store(root);
  const queue = new Queue(store, engine, async (ctx, job) => {
    if (queue.current !== ctx || !website) throw new Error('请先登录任务所属账号');
    const client = website;
    try { return await client.episodes(job.seasonId, job.sourceId); }
    catch (error) { if (error.status === 401 && website === client) detach(); throw error; }
  });
  const lockfile = inside(root, '.runtime', 'server.lock');
  if (lock) {
    if (fs.existsSync(lockfile)) {
      const pid = Number(fs.readFileSync(lockfile, 'utf8'));
      let alive = false;
      if (Number.isInteger(pid) && pid > 0) try { process.kill(pid, 0); alive = true; } catch (e) { alive = e.code !== 'ESRCH'; }
      if (alive) throw new Error('下载器已经运行，请打开已有本地页面');
      fs.unlinkSync(lockfile);
    }
    fs.writeFileSync(lockfile, String(process.pid), { flag: 'wx', mode: 0o600 });
  }
  const csrf = randomBytes(32).toString('hex'), localSession = randomBytes(32).toString('hex');
  let website = null, user = null, origin = '', base = '', syncing = false, lastSyncError = null;
  let mutation = Promise.resolve();
  const detach = () => { queue.detach(); website = null; user = null; };
  const json = (res, data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); };
  const body = async req => {
    let text = ''; for await (const chunk of req) { text += chunk; if (text.length > 64000) throw new Error('请求过大'); }
    const data = JSON.parse(text); if (!data || Array.isArray(data) || typeof data !== 'object') throw new Error('请求格式无效'); return data;
  };
  async function sync() {
    const client = website, ctx = queue.context();
    syncing = true;
    try {
      const items = await client.collections();
      if (website !== client || queue.current !== ctx) return;
      queue.updateItems(items); lastSyncError = null;
    } catch (error) {
      lastSyncError = error.message;
      if (error.status === 401 && website === client) detach();
      throw error;
    } finally { syncing = false; }
  }
  async function route(req, res) {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('Content-Security-Policy', CSP);
    if (req.headers.host !== new URL(base).host || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] === 'cross-site'))
      return json(res, { error: '只允许本机页面访问' }, 403);
    const url = new URL(req.url, base);
    if (req.method === 'GET' && url.pathname === '/api/bootstrap') {
      res.setHeader('Set-Cookie', `hongumi_local=${localSession}; HttpOnly; SameSite=Strict; Path=/`);
      return json(res, { csrf });
    }
    if (url.pathname.startsWith('/api/')) {
      const cookies = String(req.headers.cookie || '').split(/;\s*/);
      if (req.headers['x-local-token'] !== csrf || !cookies.includes(`hongumi_local=${localSession}`))
        return json(res, { error: '本地会话已失效，请刷新页面' }, 403);
      if (req.method === 'POST' && (req.headers.origin !== base || !req.headers['content-type']?.startsWith('application/json')))
        return json(res, { error: '来源或请求格式无效' }, 403);
      if (req.method === 'GET' && url.pathname === '/api/cover') {
        if (!website || !user) return json(res, { error: '请先登录' }, 401);
        const client = website;
        const id = url.searchParams.get('id');
        const item = queue.context().state.items.find(row => row.id === id);
        if (!item) { res.writeHead(404); return res.end(); }
        const abort = new AbortController();
        res.once('close', () => abort.abort());
        let image;
        try { image = await client.cover(item.cover, abort.signal); }
        catch { res.writeHead(502); return res.end(); }
        if (website !== client || !image) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': image.mime, 'Content-Length': image.bytes.length });
        return res.end(image.bytes);
      }
      if (req.method === 'GET' && url.pathname === '/api/state') return json(res, { user, origin, syncing, error: lastSyncError,
        ...(user ? queue.list(url.searchParams) : {}) });
      if (req.method === 'GET' && url.pathname === '/api/task') return json(res, queue.details(url.searchParams.get('sourceId')));
      if (req.method === 'GET' && url.pathname === '/api/archive') return json(res, queue.list(url.searchParams, true));
      if (req.method !== 'POST') return json(res, { error: '未找到' }, 404);
      const data = await body(req);
      // Serialize login/sync/logout/enqueue so late responses never cross accounts.
      const operation = mutation.then(async () => {
        if (url.pathname === '/api/login') {
          if (typeof data.email !== 'string' || data.email.length > 254 || typeof data.password !== 'string' || data.password.length > 128)
            throw new Error('请填写邮箱和密码');
          if (user) throw new Error('请先退出当前账号');
          const client = websiteFactory(data.origin);
          const identity = await client.login(data.email, data.password);
          origin = client.origin; website = client; user = identity; lastSyncError = null;
          queue.attach(origin, user);
          try { await sync(); } catch { /* Login remains usable with the previous complete snapshot. */ }
          return { ok: true };
        }
        if (!user || !website) throw Object.assign(new Error('请先登录'), { status: 401 });
        if (url.pathname === '/api/logout') {
          const client = website; detach(); lastSyncError = null;
          try { await client.call('/api/logout', {}); } catch { /* Local credentials were already discarded. */ }
          return { ok: true };
        }
        if (url.pathname === '/api/sync') { await sync(); return { ok: true }; }
        if (url.pathname === '/api/enqueue' || (url.pathname === '/api/control' && data.action === 'resume')) {
          try { await website.call('/api/download/me'); }
          catch (error) { if (error.status === 401) detach(); throw error; }
        }
        if (url.pathname === '/api/enqueue') return { count: queue.enqueue(data.ids) };
        if (url.pathname === '/api/archive') {
          if (data.archived !== undefined && typeof data.archived !== 'boolean') throw new Error('归档参数无效');
          if (data.all === true) {
            if (data.archived === false || !data.filter || typeof data.filter !== 'object' || Array.isArray(data.filter)) throw new Error('归档筛选参数无效');
            return { count: queue.archiveMatching(new URLSearchParams({ q: String(data.filter.q || ''), downloadState: String(data.filter.downloadState || 'all') })) };
          }
          return { count: queue.archive(data.ids, data.archived !== false) };
        }
        if (url.pathname === '/api/control') {
          if (data.sourceId !== undefined && (typeof data.sourceId !== 'string' || !/^[\w-]{1,160}$/.test(data.sourceId))) throw new Error('任务 ID 无效');
          queue.control(data.action, data.sourceId); return { ok: true };
        }
        throw Object.assign(new Error('未找到'), { status: 404 });
      });
      mutation = operation.catch(() => {});
      return json(res, await operation);
    }
    const assets = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };
    if (req.method === 'GET' && url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
    const asset = assets[url.pathname];
    if (req.method !== 'GET' || !asset) return json(res, { error: '未找到' }, 404);
    res.writeHead(200, { 'Content-Type': asset[1] + '; charset=utf-8' }); res.end(fs.readFileSync(path.join(ROOT, 'web', asset[0])));
  }
  const server = http.createServer((req, res) => route(req, res).catch(error => {
    if (!res.headersSent) json(res, { error: String(error.message).slice(0, 200) }, error.status || 400); else res.end();
  }));
  server.requestTimeout = 30000; server.headersTimeout = 10000;
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
  } catch (error) { if (lock) fs.unlinkSync(lockfile); throw error; }
  return { server, base, queue, close: async () => {
    detach(); engine.close?.(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    if (lock && fs.existsSync(lockfile)) fs.unlinkSync(lockfile);
  } };
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('请使用 Node.js 22 或以上版本');
  const app = await startServer();
  console.log(`Hongumi 本地下载器：${app.base}\n仅在本机运行，按 Ctrl+C 停止。`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { await app.close(); process.exit(0); });
}
