import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const keyOf = value => createHash('sha256').update(value).digest('hex').slice(0, 24);
export function safeName(value) {
  const clean = String(value).normalize('NFC').replace(/[\x00-\x1f\x7f\\/:*?"<>|]/g, '_')
    .replace(/^[. ]+|[. ]+$/g, '').slice(0, 70).replace(/[. ]+$/g, '');
  return !clean || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(clean) ? `_${clean || '未命名'}` : clean;
}
// Every existing component is checked as well: lexical checks alone allow symlink escapes.
export function inside(root, ...segments) {
  root = path.resolve(root);
  const result = path.resolve(root, ...segments);
  if (result !== root && !result.startsWith(root + path.sep)) throw new Error('路径越界');
  let current = root;
  for (const part of ['', ...path.relative(root, result).split(path.sep).filter(Boolean)]) {
    current = path.join(current, part);
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) throw new Error('不允许符号链接目录');
  }
  return result;
}
export function atomicJSON(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value, null, 2)); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}
export function readJSON(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { throw new Error('本地记录损坏，请保留文件后检查，未覆盖原记录'); }
}
export function validMP4(file, expectedSize) {
  try {
    if (fs.lstatSync(file).isSymbolicLink()) return false;
    const size = fs.statSync(file).size;
    if (size < 24 || (expectedSize !== undefined && size !== expectedSize)) return false;
    const fd = fs.openSync(file, 'r');
    let offset = 0, ftyp = false, moov = false, mdat = false, count = 0;
    try {
      while (offset < size && count++ < 100000) {
        const head = Buffer.alloc(16);
        if (fs.readSync(fd, head, 0, Math.min(16, size - offset), offset) < 8) return false;
        let length = head.readUInt32BE(0);
        const type = head.toString('ascii', 4, 8);
        if (length === 1) { const large = head.readBigUInt64BE(8); if (large > BigInt(Number.MAX_SAFE_INTEGER)) return false; length = Number(large); }
        else if (length === 0) length = size - offset;
        if (length < (head.readUInt32BE(0) === 1 ? 16 : 8) || offset + length > size) return false;
        ftyp ||= type === 'ftyp'; moov ||= type === 'moov'; mdat ||= type === 'mdat' && length > 8;
        offset += length;
      }
    } finally { fs.closeSync(fd); }
    return offset === size && ftyp && moov && mdat;
  } catch { return false; }
}
export class Store {
  constructor(root) {
    this.root = path.resolve(root);
    this.runtime = inside(this.root, '.runtime');
    fs.mkdirSync(this.runtime, { recursive: true, mode: 0o700 });
  }
  open(origin, user) {
    const account = keyOf(`${origin}\n${user.id}`);
    const file = inside(this.runtime, `${account}.json`);
    const accountsFile = inside(this.runtime, 'accounts.json');
    const accounts = readJSON(accountsFile, {});
    if (!accounts[account]) {
      const base = safeName(user.username);
      const occupied = new Set(Object.values(accounts));
      accounts[account] = occupied.has(base) ? `${base}_${account.slice(0, 8)}` : base;
      atomicJSON(accountsFile, accounts);
    }
    const state = readJSON(file, { version: 1, account, folder: accounts[account], items: [], jobs: {}, syncedAt: null });
    if (state.version !== 1 || state.account !== account) throw new Error('本地数据版本或账号不匹配');
    if (!state.jobs || typeof state.jobs !== 'object' || Array.isArray(state.jobs) || !Array.isArray(state.items)) throw new Error('本地任务记录结构无效');
    Object.setPrototypeOf(state.jobs, null);
    state.archives ??= {};
    if (typeof state.archives !== 'object' || Array.isArray(state.archives)) throw new Error('本地归档记录结构无效');
    Object.setPrototypeOf(state.archives, null);
    for (const job of Object.values(state.jobs)) if (job.status === 'running' || job.status === 'queued') job.status = 'paused';
    const save = () => { inside(this.root, path.relative(this.root, file)); atomicJSON(file, state); };
    save();
    return { state, save, dir: (...parts) => inside(this.root, 'downloads', state.folder, ...parts) };
  }
}
