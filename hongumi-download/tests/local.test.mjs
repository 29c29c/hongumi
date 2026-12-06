import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Store, safeName, inside, validMP4 } from '../src/storage.mjs';
import { Queue } from '../src/queue.mjs';
import { Website, websiteOrigin } from '../src/website.mjs';
import { startServer } from '../src/server.mjs';
import network from '../src/engine-network.cjs';

const root = fileURLToPath(new URL('../.runtime/tests/', import.meta.url));
function sandbox(t) { fs.mkdirSync(root, { recursive: true }); const dir = fs.mkdtempSync(path.join(root, 'case-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; }
export function mp4() { return Buffer.concat(['ftyp', 'moov', 'mdat'].map(type => { const b = Buffer.alloc(type === 'moov' ? 8 : 16); b.writeUInt32BE(b.length); b.write(type, 4); return b; })); }
function items(count = 23) { return Array.from({ length: count }, (_, i) => ({ id: 'c' + i, sourceId: String(7621200213801176100n + BigInt(i)), title: '短剧 ' + i,
  seasonId: 's' + i, cover: '', episodeCount: 2, status: 'DOING', collectedAt: new Date(2000000000000 - i * 1000).toISOString(), collectedAtSource: 'created' })); }
const user = { id: 'u1', username: '测试账号' };
const origin = 'https://hongumi.example';
function engineFor(dir, fail = () => false) { const source = inside(dir, 'source.mp4'); fs.writeFileSync(source, mp4()); return {
  episodes: async () => [{ vid: '10000000000001', number: 1 }, { vid: '10000000000002', number: 2 }],
  download: async (_, vid) => { if (fail(vid)) throw Object.assign(new Error('测试上游限制'), { blocked: true }); return source; }, close() {}, reset() {} }; }
async function idle(queue) { for (let i = 0; i < 300 && queue.busy; i++) await delay(10); assert.equal(queue.busy, false); }

test('paths reject traversal and symlinks; filenames and MP4 structure are checked', t => {
  const dir = sandbox(t);
  assert.throws(() => inside(dir, '../escape'));
  fs.symlinkSync(path.dirname(dir), path.join(dir, 'link')); assert.throws(() => inside(dir, 'link', 'file'));
  assert.equal(safeName('../CON'), '_CON'); assert.equal(safeName('CON'), '_CON');
  const file = path.join(dir, 'video.mp4'); fs.writeFileSync(file, mp4()); assert.ok(validMP4(file));
  fs.appendFileSync(file, 'broken'); assert.equal(validMP4(file), false);
  for (const host of ['http://qznovelvod.com/x', 'https://qznovelvod.com.evil.example/x', 'https://u:p@fqnovel.com/x']) assert.throws(() => network.allowed(host));
  assert.equal(network.allowed('https://a.qznovelvod.com/video').hostname, 'a.qznovelvod.com');
  for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '::1', '::ffff:127.0.0.1', '169.254.169.254']) assert.equal(network.publicAddress(ip), false);
});

test('account isolation, 20-per-page filtering, duplicate tasks, missing files and supplemental episodes', async t => {
  const dir = sandbox(t); const engine = engineFor(dir); const store = new Store(dir); const queue = new Queue(store, engine);
  queue.attach(origin, user); const favorites = items(); queue.updateItems(favorites);
  assert.equal(queue.list(new URLSearchParams()).items.length, 20);
  assert.equal(queue.list(new URLSearchParams('page=2')).items.length, 3);
  assert.equal(queue.enqueue([favorites[0].id, favorites[0].id]), 1); await idle(queue);
  assert.equal(queue.details(favorites[0].sourceId).status, 'done'); assert.equal(queue.enqueue([favorites[0].id]), 0);
  assert.equal(queue.list(new URLSearchParams('hideDone=1')).items.length, 20);
  assert.equal(queue.list(new URLSearchParams('hideDone=1')).total, 22);
  const ctx = queue.context(), job = queue.details(favorites[0].sourceId);
  fs.unlinkSync(queue.file(ctx, job, job.episodes[0])); assert.equal(queue.list(new URLSearchParams()).completed, 0);
  queue.enqueue([favorites[0].id]); await idle(queue); assert.equal(job.status, 'done');
  favorites[0].episodeCount = 3; queue.updateItems(favorites); assert.equal(job.status, 'partial');
  queue.attach(origin, { ...user, id: 'u2' }); assert.equal(queue.context().state.items.length, 0);
  queue.attach('https://another.example', user); assert.equal(queue.context().state.items.length, 0);
  queue.attach(origin, user); assert.equal(queue.context().state.items.length, 23);
});

test('rate limiting pauses queue; persisted tasks require manual resume after restart', async t => {
  const dir = sandbox(t), queue = new Queue(new Store(dir), engineFor(dir, () => true));
  queue.attach(origin, user); queue.updateItems(items(2)); queue.enqueue(['c0', 'c1']); await idle(queue);
  assert.equal(queue.details(items()[0].sourceId).status, 'paused');
  assert.equal(queue.details(items()[1].sourceId).status, 'paused');
  const restored = new Queue(new Store(dir), engineFor(dir)); restored.attach(origin, user);
  assert.equal(restored.list(new URLSearchParams()).active, 0);
  restored.control('resume'); await idle(restored); assert.equal(restored.list(new URLSearchParams()).completed, 2);
});

test('cancelled tasks stay cancelled on global resume; explicit retry resets a blocked engine', async t => {
  const dir = sandbox(t); let blocked = true, resets = 0;
  const engine = engineFor(dir, () => blocked);
  engine.reset = () => { blocked = false; resets++; };
  const queue = new Queue(new Store(dir), engine);
  queue.attach(origin, user); queue.updateItems(items(2)); queue.enqueue(['c0', 'c1']); await idle(queue);
  assert.equal(queue.details(items()[0].sourceId).status, 'paused');
  queue.control('cancel', items()[1].sourceId);
  queue.control('resume'); await idle(queue);
  assert.equal(queue.details(items()[0].sourceId).status, 'done');
  assert.equal(queue.details(items()[1].sourceId).status, 'cancelled'); assert.equal(resets, 1);
});

test('partial success is never marked done; switching accounts stops new episode dispatch', async t => {
  const dir = sandbox(t), engine = engineFor(dir); let release, started;
  const ready = new Promise(resolve => started = resolve);
  engine.episodes = async () => { started(); await new Promise(resolve => release = resolve); return [{ vid: '10000000000001', number: 1 }]; };
  const queue = new Queue(new Store(dir), engine); queue.attach(origin, user); queue.updateItems(items(1)); queue.enqueue(['c0']);
  await ready; queue.attach(origin, { ...user, id: 'other' }); release(); await idle(queue);
  queue.attach(origin, user); assert.equal(queue.details(items()[0].sourceId).status, 'paused');
  assert.equal(queue.list(new URLSearchParams()).completed, 0);
});

test('website session is memory-only, origin-bound, and collection sync validates complete pagination', async () => {
  assert.throws(() => websiteOrigin('http://remote.example')); assert.throws(() => websiteOrigin('https://user:pw@example.com'));
  assert.equal(websiteOrigin('http://127.0.0.1:3000'), 'http://127.0.0.1:3000');
  const calls = [];
  const client = new Website(origin, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/api/login')) return new Response('{}', { headers: { 'set-cookie': 'hongumi_session=' + 'a'.repeat(64) + '; HttpOnly' } });
    if (url.endsWith('/api/download/me')) return Response.json(user);
    return Response.json({ items: items(1), nextCursor: null });
  });
  await client.login('test@example.com', 'password'); assert.equal((await client.collections()).length, 1);
  assert.equal(calls[0].init.headers.Origin, origin); assert.equal(calls[1].init.headers.Cookie, 'hongumi_session=' + 'a'.repeat(64));
  assert.equal(calls[0].init.redirect, 'error');
  client.request = async () => Response.json({ items: items(1), nextCursor: 'repeated' });
  await assert.rejects(client.collections(), /分页异常/);
});

test('HTTP flow protects local API, reads favorites, persists queue, and clears login on logout', async t => {
  const dir = sandbox(t); let calls = 0;
  const app = await startServer({ root: dir, port: 0, engine: engineFor(dir), websiteFactory: () => ({ origin,
    login: async () => user, collections: async () => { calls++; return items(); },
    episodes: async () => [{ vid: '10000000000001', number: 1 }, { vid: '10000000000002', number: 2 }], call: async () => user }) });
  t.after(() => app.close());
  const bootstrap = await fetch(app.base + '/api/bootstrap'); const csrf = (await bootstrap.json()).csrf;
  const cookie = bootstrap.headers.getSetCookie()[0].split(';')[0];
  const call = (route, data, extra = {}) => fetch(app.base + route, { method: data ? 'POST' : 'GET', headers: {
    'X-Local-Token': csrf, Cookie: cookie, Origin: app.base, 'Content-Type': 'application/json', ...extra }, body: data ? JSON.stringify(data) : undefined });
  assert.equal((await fetch(app.base + '/api/state')).status, 403);
  assert.equal((await call('/api/login', { origin, email: 'test@example.com', password: 'private' }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('/api/login', { origin, email: 'test@example.com', password: 'private' })).status, 200);
  const state = await (await call('/api/state')).json(); assert.equal(state.items.length, 20); assert.equal(calls, 1);
  await call('/api/state?page=2'); assert.equal(calls, 1);
  await call('/api/enqueue', { ids: ['c0'] }); await idle(app.queue);
  assert.equal((await (await call('/api/state?hideDone=1')).json()).total, 22);
  await call('/api/logout', {}); assert.equal((await (await call('/api/state')).json()).user, null);
  const disk = fs.readdirSync(path.join(dir, '.runtime')).filter(f => f.endsWith('.json')).map(f => fs.readFileSync(path.join(dir, '.runtime', f), 'utf8')).join('');
  assert.ok(!disk.includes('private')); assert.ok(!disk.includes('hongumi_session'));
});

test('archived backup markers survive missing files, restart, refresh and resume; unarchive restores local status', async t => {
  const dir = sandbox(t), queue = new Queue(new Store(dir), engineFor(dir));
  queue.attach(origin, user); queue.updateItems(items()); queue.enqueue(['c0']); await idle(queue);
  const ctx = queue.context(), job = ctx.state.jobs[items()[0].sourceId];
  fs.unlinkSync(queue.file(ctx, job, job.episodes[0]));
  assert.equal(queue.list(new URLSearchParams('downloadState=abnormal')).total, 1);
  assert.equal(queue.archive(['c0', 'c1']), 2);
  assert.equal(queue.enqueue(['c0', 'c1']), 0);
  queue.control('resume'); await idle(queue);
  assert.equal(queue.list(new URLSearchParams('downloadState=archived')).total, 2);
  assert.equal(queue.list(new URLSearchParams('downloadState=undownloaded')).total, 21);
  assert.equal(queue.list(new URLSearchParams('downloadState=abnormal')).total, 0);
  const restored = new Queue(new Store(dir), engineFor(dir)); restored.attach(origin, user); restored.updateItems(items());
  assert.equal(restored.list(new URLSearchParams()).archived, 2);
  assert.equal(restored.list(new URLSearchParams('downloadState=archived')).items[0].downloadStatus, 'archived');
  restored.attach(origin, { ...user, id: 'other-archive-user' }); restored.updateItems(items());
  assert.equal(restored.list(new URLSearchParams()).archived, 0);
  restored.attach(origin, user); assert.equal(restored.archive(['c0'], false), 1);
  assert.equal(restored.list(new URLSearchParams('downloadState=abnormal')).total, 1);
  assert.throws(() => restored.archive(['foreign-collection']), /不属于/);
});

test('archive selection spans all filtered pages without moving downloaded files', async t => {
  const dir = sandbox(t), queue = new Queue(new Store(dir), engineFor(dir));
  queue.attach(origin, user); queue.updateItems(items()); queue.enqueue(['c0']); await idle(queue);
  const ctx = queue.context(), job = ctx.state.jobs[items()[0].sourceId], file = queue.file(ctx, job, job.episodes[0]);
  assert.equal(queue.list(new URLSearchParams('downloadState=downloaded'), true).total, 1);
  assert.equal(queue.archiveMatching(new URLSearchParams('downloadState=downloaded')), 1);
  assert.ok(fs.existsSync(file));
  assert.equal(queue.list(new URLSearchParams('downloadState=undownloaded'), true).items.length, 20);
  assert.equal(queue.archiveMatching(new URLSearchParams('downloadState=undownloaded')), 22);
  assert.equal(queue.list(new URLSearchParams('downloadState=archived')).total, 23);
  assert.equal(queue.archiveMatching(new URLSearchParams()), 0);
});

test('archive refuses queued and in-flight jobs even immediately after pause', async t => {
  const dir = sandbox(t), engine = engineFor(dir); let release, started;
  const ready = new Promise(resolve => started = resolve);
  engine.episodes = async () => { started(); await new Promise(resolve => release = resolve); return [{ vid: '10000000000001', number: 1 }, { vid: '10000000000002', number: 2 }]; };
  const queue = new Queue(new Store(dir), engine); queue.attach(origin, user); queue.updateItems(items(2)); queue.enqueue(['c0', 'c1']);
  await ready;
  assert.throws(() => queue.archive(['c1']), /暂停/);
  queue.control('pause'); assert.throws(() => queue.archive(['c0']), /等待/);
  assert.equal(queue.list(new URLSearchParams(), true).total, 1);
  release(); await idle(queue); assert.equal(queue.archive(['c0', 'c1']), 2);
});
