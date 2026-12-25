import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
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

test('download worker saves the original track and stops on empty HTTP 200 with Retry-After', { timeout: 10000 }, async t => {
  const dir = sandbox(t);
  fs.writeFileSync(path.join(dir, 'sample.mp4'), mp4());
  const child = fork(new URL('../src/engine-worker.cjs', import.meta.url), [], {
    cwd: dir,
    execArgv: ['--require', fileURLToPath(new URL('./fixtures/upstream.cjs', import.meta.url))],
    env: { HONGGUO_STREAM_CACHE: dir, HG_DEVICE_ID: '1234567890123456', HONGGUO_SESSION_API_KEY: 'managed-local' },
  });
  t.after(() => child.kill());
  const download = async vid => {
    const reply = once(child, 'message');
    child.send({ action: 'download', sourceId: '7481108346636864536', id: vid, vid });
    return (await reply)[0];
  };
  const first = await download('10000000000001');
  assert.equal(first.error, undefined);
  assert.equal(first.value, path.join(dir, '10000000000001_best_source.mp4'));
  assert.deepEqual(fs.readFileSync(first.value), mp4());
  assert.deepEqual(first.network.map(e => e.host), ['log5-applog-lf.fqnovel.com', 'reading.snssdk.com', 'test.qznovelvod.com']);
  const denied = await download('10000000000002');
  assert.equal(denied.blocked, true);
  assert.equal(denied.network.length, 4);
  const next = await download('10000000000003');
  assert.equal(next.blocked, true);
  assert.deepEqual(next.network, denied.network);
});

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
    cover: async () => ({mime:'image/png', bytes:Buffer.from([137,80,78,71])}),
    episodes: async () => [{ vid: '10000000000001', number: 1 }, { vid: '10000000000002', number: 2 }], call: async () => user }) });
  t.after(() => app.close());
  const bootstrap = await fetch(app.base + '/api/bootstrap'); const csrf = (await bootstrap.json()).csrf;
  const cookie = bootstrap.headers.getSetCookie()[0].split(';')[0];
  const call = (route, data, extra = {}) => fetch(app.base + route, { method: data ? 'POST' : 'GET', headers: {
    'X-Local-Token': csrf, Cookie: cookie, Origin: app.base, 'Content-Type': 'application/json', ...extra }, body: data ? JSON.stringify(data) : undefined });
  assert.equal((await fetch(app.base + '/api/state')).status, 403);
  assert.equal((await call('/api/login', { origin, email: 'test@example.com', password: 'private' }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('/api/login', { origin, email: 'test@example.com', password: 'private' })).status, 200);
  assert.equal((await fetch(app.base + '/api/cover?id=c0')).status, 403);
  assert.equal((await call('/api/cover?id=not-in-collection')).status, 404);
  const cover = await call('/api/cover?id=c0');
  assert.equal(cover.headers.get('Cache-Control'), 'no-store');
  assert.equal(cover.headers.get('Content-Type'), 'image/png');
  assert.equal((await cover.arrayBuffer()).byteLength, 4);
  const state = await (await call('/api/state')).json(); assert.equal(state.items.length, 20); assert.equal(calls, 1);
  await call('/api/state?page=2'); assert.equal(calls, 1);
  await call('/api/enqueue', { ids: ['c0'] }); await idle(app.queue);
  assert.equal((await (await call('/api/state?hideDone=1')).json()).total, 22);
  await call('/api/logout', {}); assert.equal((await (await call('/api/state')).json()).user, null);
  assert.equal((await call('/api/cover?id=c0')).status, 401);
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

test('empty responses cool down once and resume only missing episodes, without resetting the engine', async t => {
  const dir = sandbox(t), engine = engineFor(dir), download = engine.download;
  const attempts = [], waits = [];
  engine.reset = () => assert.fail('automatic recovery must not reset the SDK');
  engine.download = async (id, vid) => {
    attempts.push(vid);
    if (vid.endsWith('2') && !waits.length)
      throw Object.assign(new Error('empty'), { retryAt: Date.now() + 30000 });
    return download(id, vid);
  };
  const queue = new Queue(new Store(dir), engine);
  queue.waitForSource = async ms => { waits.push(ms); };
  queue.attach(origin, user); queue.updateItems(items(1)); queue.enqueue(['c0']); await idle(queue);
  assert.equal(waits.length, 1); assert.ok(waits[0] > 25000);
  assert.deepEqual(attempts.map(v => v.slice(-1)), ['1', '2', '2']);
  assert.equal(queue.details(items()[0].sourceId).status, 'done');
});

test('persistent empty responses pause the entire queue and never fail untouched episodes', async t => {
  const dir = sandbox(t), engine = engineFor(dir); let attempts = 0, waits = 0;
  const short = engine.episodes;
  engine.episodes = async id => id === items(2)[1].sourceId ? short() : Array.from({length:433}, (_,i) => ({number:i+1, vid:String(10000000000000+i)}));
  engine.download = async () => { attempts++; throw Object.assign(new Error('empty'), { retryAt: Date.now() + 30000 }); };
  const queue = new Queue(new Store(dir), engine);
  queue.waitForSource = async () => { waits++; };
  queue.attach(origin,user); queue.updateItems(items(2)); queue.enqueue(['c0','c1']); await idle(queue);
  const job = queue.details(items()[0].sourceId);
  assert.equal(attempts,3); assert.equal(waits,1);
  assert.match(job.error, /空响应/); assert.equal(job.status, 'paused');
  assert.equal(job.episodes.filter(e=>e.status==='pending').length,433);
  assert.equal(queue.details(items()[1].sourceId).status,'paused');
  engine.download = engineFor(dir).download;
  queue.control('resume',items()[1].sourceId); await idle(queue);
  assert.equal(queue.details(items()[1].sourceId).status,'done');
});

test('pause interrupts the wait without dispatching a probe', async t => {
  const dir = sandbox(t), engine = engineFor(dir);
  let attempts = 0;
  engine.download = async () => { attempts++; throw Object.assign(new Error('empty'), { retryAt: Date.now() + 30000 }); };
  const queue = new Queue(new Store(dir), engine);
  queue.attach(origin,user); queue.updateItems(items(1)); queue.enqueue(['c0']);
  await delay(30); assert.ok(queue.cooldown); queue.control('pause'); await idle(queue);
  assert.equal(attempts,2); assert.equal(queue.details(items()[0].sourceId).status,'paused');
});

test('SDK empty, circuit-open, refusal and session errors remain distinct without leaking payloads', async () => {
  const { default: { engineFailure } } = await import('../src/engine-errors.cjs');
  const until = Date.now()+65000;
  const classify = (code, extra={}) => engineFailure({ code, message:'private-token', ...extra },false,{openUntil:until},'download');
  for (const code of ['PLAYBACK_EMPTY_RESPONSE','PLAYBACK_CIRCUIT_OPEN']) {
    const result = classify(code);
    assert.equal(result.retryAt,until); assert.ok(!JSON.stringify(result).includes('private-token'));
  }
  assert.equal(classify('PLAYBACK_EMPTY_RESPONSE',{backoff:true}).blocked,true);
  assert.equal(classify('BUSINESS_REJECTED').retryable,false);
  assert.equal(classify('BUSINESS_REJECTED', {businessCode:110001}).blocked,true);
  assert.equal(classify('DEVICE_REGISTRATION_FAILED').blocked,true);
  assert.equal(classify('UPSTREAM_BLOCKED').blocked,true);
});

test('only fetch archived images on the configured website, without cookies, redirects or disk cache', async () => {
  const { createHash } = await import('node:crypto');
  const source = 'https://cdn.example/image.heic?expires=0';
  const key = createHash('sha256').update(source).digest('hex');
  let calls=0;
  const client = new Website(origin, async (url, init) => {
    calls++;
    assert.equal(url, origin+'/api/covers/'+key+'?local=1');
    assert.equal(init.headers.Cookie,undefined);
    assert.equal(init.cache,'no-store'); assert.equal(init.redirect,'error');
    return new Response(new Uint8Array([255,216,255]), {headers:{'Content-Type':'image/jpeg'}});
  });
  client.cookie='hongumi_session=private';
  assert.equal((await client.cover(source)).mime,'image/jpeg');
  assert.equal((await client.cover('/api/covers/'+key)).bytes.length,3);
  assert.equal(await client.cover('//other.example/url'),null);
  assert.equal(await client.cover('/api/covers/../../logout'),null);
  assert.equal(calls,2);
  client.request=async()=>new Response('<html>',{headers:{'Content-Type':'text/html'}});
  assert.equal(await client.cover(source),null);
  client.request=async()=>new Response(new Uint8Array(5242881),{headers:{'Content-Type':'image/png'}});
  await assert.rejects(client.cover(source),/过大/);
});
