import { fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, randomBytes } from 'node:crypto';
import { inside, readJSON, atomicJSON } from './storage.mjs';
const ROOT = fileURLToPath(new URL('../', import.meta.url));
export class Engine {
  constructor(root = ROOT) { this.root = root; this.pending = new Map(); this.network = []; }
  start() {
    if (this.child) return;
    const work = inside(this.root, '.runtime', 'engine');
    fs.mkdirSync(work, { recursive: true, mode: 0o700 });
    const keys = inside(this.root, '.runtime', 'engine', 'server', 'config', 'apikeys.json');
    fs.mkdirSync(path.dirname(keys), { recursive: true, mode: 0o700 });
    const identityFile = inside(this.root, '.runtime', 'device.json');
    const identity = readJSON(identityFile, { deviceId: String(randomBytes(8).readBigUInt64BE() % 9000000000000000n + 1000000000000000n) });
    atomicJSON(identityFile, identity);
    const child = fork(path.join(ROOT, 'src/engine-worker.cjs'), [], { cwd: work, silent: true,
      env: { PATH: process.env.PATH || '', SYSTEMROOT: process.env.SYSTEMROOT || '',
        HONGGUO_CONFIG: path.join(ROOT, 'vendor/hongguo-web/server/config/config.json'),
        HONGGUO_STREAM_CACHE: inside(this.root, '.runtime', 'engine', 'cache'),
        HG_THROTTLE_MS: '1000', HONGGUO_SESSION_API_KEY: 'managed-local',
        HG_DEVICE_ID: identity.deviceId } });
    this.child = child;
    child.stdout.resume(); child.stderr.resume();
    child.on('message', message => {
      const item = this.pending.get(message.id); if (!item) return;
      clearTimeout(item.timer); this.pending.delete(message.id); this.network = message.network || [];
      if (message.error) {
        const { blocked, retryAt, retryable } = message;
        item.reject(Object.assign(new Error(message.error), { blocked, retryAt, retryable }));
      } else item.resolve(message.value);
    });
    const failed = () => { if (this.child !== child) return; this.child = null;
      for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(new Error('下载引擎已停止')); } this.pending.clear(); };
    child.on('exit', failed); child.on('error', failed);
  }
  call(action, sourceId, vid) {
    this.start();
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => this.close(), 180000);
      this.pending.set(id, { resolve, reject, timer });
      this.child.send({ id, action, sourceId, vid });
    });
  }
  episodes(sourceId) { return this.call('episodes', sourceId); }
  download(sourceId, vid) { return this.call('download', sourceId, vid); }
  reset() { if (!this.pending.size) this.close(); }
  close() { const child = this.child; this.child = null;
    for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(new Error('下载引擎已停止')); } this.pending.clear(); child?.kill(); }
}
