import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { safeName, keyOf, validMP4, inside } from './storage.mjs';

export class Queue {
  constructor(store, engine, resolveEpisodes) { this.store = store; this.engine = engine; this.resolveEpisodes = resolveEpisodes; this.accounts = new Map(); this.current = null; this.busy = false; this.needsReset = false; }
  attach(origin, user) {
    this.detach();
    const id = keyOf(`${origin}\n${user.id}`);
    if (!this.accounts.has(id)) this.accounts.set(id, this.store.open(origin, user));
    this.current = this.accounts.get(id);
    return this.current;
  }
  detach() {
    this.cooldown?.abort();
    if (this.current) {
      for (const job of Object.values(this.current.state.jobs))
        if (['queued', 'running'].includes(job.status)) job.status = 'paused';
      this.current.save(); this.current = null;
    }
  }
  context() { if (!this.current) throw new Error('请先登录'); return this.current; }
  file(ctx, job, ep) { return ctx.dir(job.folder, `第${String(ep.number).padStart(3, '0')}集.mp4`); }
  reconcile(ctx, job) {
    let done = 0;
    for (const ep of job.episodes) {
      if (ep.status === 'done' && validMP4(this.file(ctx, job, ep), ep.size)) done++;
      else if (ep.status === 'done') { ep.status = 'pending'; ep.error = '文件缺失或无效'; }
    }
    job.done = done;
    const complete = job.episodes.length >= job.expected && job.episodes.length > 0 && done === job.episodes.length;
    if (complete) job.status = 'done';
    else if (job.status === 'done') job.status = done ? 'partial' : 'paused';
    return complete;
  }
  updateItems(items) {
    const ctx = this.context();
    ctx.state.items = items; ctx.state.syncedAt = new Date().toISOString();
    for (const item of items) {
      const job = ctx.state.jobs[item.sourceId];
      if (job) { job.expected = Math.max(job.expected, item.episodeCount); this.reconcile(ctx, job); }
    }
    ctx.save();
  }
  isArchived(ctx, sourceId) { return Object.hasOwn(ctx.state.archives, sourceId); }
  archiveEligible(ctx, item) {
    const job = ctx.state.jobs[item.sourceId];
    return !this.isArchived(ctx, item.sourceId) && (!job ||
      (!['queued', 'running'].includes(job.status) && this.executing !== job));
  }
  entries(ctx) {
    return ctx.state.items.map(item => {
      const job = ctx.state.jobs[item.sourceId], archived = this.isArchived(ctx, item.sourceId);
      if (job && !archived) this.reconcile(ctx, job);
      const abnormal = !archived && job?.status !== 'done' && !!(job?.error ||
        ['partial', 'failed'].includes(job?.status) || job?.episodes.some(ep => ep.status === 'failed' || ep.error));
      return { ...item, downloadStatus: archived ? 'archived' : job?.status || 'new', done: job?.done || 0,
        total: job ? Math.max(job.episodes.length, job.expected) : item.episodeCount,
        error: archived ? null : job?.error || null, archivedAt: ctx.state.archives[item.sourceId]?.at || null,
        downloadCategory: archived ? 'archived' : job?.status === 'done' ? 'downloaded' : abnormal ? 'abnormal' : 'undownloaded',
        folder: job ? path.join('downloads', ctx.state.folder, job.folder) : null };
    });
  }
  matching(query, archiveCandidates = false) {
    const ctx = this.context();
    const all = this.entries(ctx);
    const q = (query.get('q') || '').trim().toLocaleLowerCase();
    const status = query.get('status') || 'ALL';
    const downloadState = query.get('downloadState') || 'all';
    if (!['all', 'downloaded', 'undownloaded', 'abnormal', 'archived'].includes(downloadState)) throw new Error('下载状态筛选无效');
    const filtered = all.filter(item => (!q || item.title.toLocaleLowerCase().includes(q)) &&
      (status === 'ALL' || item.status === status) &&
      (downloadState === 'all' || item.downloadCategory === downloadState ||
        (archiveCandidates && downloadState === 'undownloaded' && item.downloadCategory === 'abnormal')) &&
      (!archiveCandidates || this.archiveEligible(ctx, item)) &&
      !(query.get('hideDone') === '1' && ['done', 'archived'].includes(item.downloadStatus)));
    return { all, filtered };
  }
  list(query, archiveCandidates = false) {
    const ctx = this.context(), { all, filtered } = this.matching(query, archiveCandidates);
    const pages = Math.max(1, Math.ceil(filtered.length / 20));
    const page = Math.max(1, Math.min(pages, Math.floor(Number(query.get('page')) || 1)));
    ctx.save();
    return { items: filtered.slice((page - 1) * 20, page * 20), page, pages, total: filtered.length,
      collectionTotal: all.length, completed: all.filter(i => i.downloadStatus === 'done').length,
      archived: all.filter(i => i.downloadStatus === 'archived').length,
      active: Object.values(ctx.state.jobs).filter(j => ['running', 'queued'].includes(j.status)).length,
      syncedAt: ctx.state.syncedAt };
  }
  archive(ids, archived = true) {
    const ctx = this.context();
    if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string')) throw new Error('请选择要归档的短剧');
    const items = [...new Set(ids)].map(id => ctx.state.items.find(item => item.id === id));
    if (items.some(item => !item)) throw new Error('条目不属于当前收藏，请刷新');
    if (archived && items.some(item => !this.isArchived(ctx, item.sourceId) && !this.archiveEligible(ctx, item)))
      throw new Error('请先暂停相关任务，并等待正在下载的单集结束后再归档');
    let count = 0;
    for (const item of items) {
      if (archived && !this.isArchived(ctx, item.sourceId)) { ctx.state.archives[item.sourceId] = { at: new Date().toISOString() }; count++; }
      else if (!archived && this.isArchived(ctx, item.sourceId)) { delete ctx.state.archives[item.sourceId]; count++; }
    }
    ctx.save(); return count;
  }
  archiveMatching(query) {
    const { filtered } = this.matching(query, true);
    return filtered.length ? this.archive(filtered.map(item => item.id)) : 0;
  }
  enqueue(ids) {
    const ctx = this.context();
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || ids.some(id => typeof id !== 'string')) throw new Error('每批请选择 1–500 部短剧');
    const requested = [...new Set(ids)].map(id => ctx.state.items.find(item => item.id === id));
    if (requested.some(item => !item)) throw new Error('选择中包含不属于当前收藏的条目，请刷新');
    let count = 0;
    for (const item of requested) {
      if (this.isArchived(ctx, item.sourceId)) continue;
      if (!/^\d{10,30}$/.test(item.sourceId)) continue;
      let job = ctx.state.jobs[item.sourceId];
      if (!job) {
        const base = safeName(item.title);
        const used = new Set(Object.values(ctx.state.jobs).map(j => j.folder));
        // Also protect pre-existing folders that have no manifest.
        const folder = used.has(base) || fs.existsSync(ctx.dir(base)) ? `${base}_${item.sourceId}` : base;
        job = ctx.state.jobs[item.sourceId] = { sourceId: item.sourceId, seasonId: item.seasonId, title: item.title, folder,
          expected: item.episodeCount, episodes: [], status: 'new', done: 0, error: null };
      }
      if (this.reconcile(ctx, job) || ['queued', 'running'].includes(job.status)) continue;
      if (['paused', 'failed', 'partial'].includes(job.status)) this.needsReset = true;
      job.status = 'queued'; job.error = null; count++;
    }
    ctx.save(); this.pump(); return count;
  }
  control(action, sourceId) {
    const ctx = this.context();
    const jobs = sourceId ? [ctx.state.jobs[sourceId]].filter(Boolean) : Object.values(ctx.state.jobs);
    if (!['pause', 'cancel', 'resume'].includes(action)) throw new Error('未知任务操作');
    for (const job of jobs) {
      if (this.isArchived(ctx, job.sourceId)) continue;
      if (job === this.executing && action !== 'resume') this.cooldown?.abort();
      if (action === 'pause' && ['queued', 'running'].includes(job.status)) job.status = 'paused';
      if (action === 'cancel' && job.status !== 'done') job.status = 'cancelled';
      if (action === 'resume' && !['done', 'queued', 'running'].includes(job.status) && (sourceId || job.status !== 'cancelled')) { job.status = 'queued'; job.error = null; }
    }
    if (action === 'resume') this.needsReset = true;
    ctx.save(); this.pump();
  }
  details(sourceId) {
    const ctx = this.context(); const job = ctx.state.jobs[sourceId];
    if (!job) throw new Error('没有此任务');
    this.reconcile(ctx, job); return job;
  }
  async pump() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.current) {
        const ctx = this.current;
        const job = Object.values(ctx.state.jobs).find(j => j.status === 'queued' && !this.isArchived(ctx, j.sourceId));
        if (!job) break;
        if (this.needsReset) { this.engine.reset?.(); this.needsReset = false; }
        this.executing = job;
        try { await this.run(ctx, job); } finally { this.executing = null; }
      }
    } catch (error) {
      const ctx = this.current;
      if (ctx) {
        for (const job of Object.values(ctx.state.jobs)) if (['running', 'queued'].includes(job.status)) {
          job.status = 'paused'; job.error = '本地任务记录写入失败，请检查磁盘空间和目录权限';
        }
        try { ctx.save(); } catch { /* Keep the prior atomic snapshot intact. */ }
      }
    } finally { this.busy = false; }
  }
  async waitForSource(ms, signal) {
    await delay(ms, undefined, { signal }).catch(error => {
      if (error.name !== 'AbortError') throw error;
    });
  }
  async run(ctx, job) {
    job.status = 'running'; ctx.save();
    const active = () => this.current === ctx && job.status === 'running';
    try {
      const episodes = this.resolveEpisodes ? await this.resolveEpisodes(ctx, job) : await this.engine.episodes(job.sourceId);
      if (!Array.isArray(episodes) || episodes.length < job.expected || !episodes.length) throw new Error('上游分集不完整，未标记完成');
      const old = new Map(job.episodes.map(ep => [ep.vid, ep]));
      job.episodes = episodes.map(ep => {
        const previous = old.get(ep.vid);
        return previous?.number === ep.number ? { ...previous, ...ep } : { ...ep, status: 'pending' };
      });
      job.expected = Math.max(job.expected, episodes.length); this.reconcile(ctx, job); ctx.save();
      // A circuit-open result is shared by every episode, not a broken file.
      // Let in-flight work settle, then retry only one missing episode first.
      let cursor = 0, retryAt = 0, resumeFrom = Infinity;
      const pauseQueue = message => {
        job.error = message;
        for (const other of Object.values(ctx.state.jobs))
          if (['running', 'queued'].includes(other.status)) other.status = 'paused';
      };
      const worker = async () => {
        while (active() && !retryAt) {
          const index = cursor++, ep = job.episodes[index]; if (!ep) break;
          if (ep.status === 'done') continue;
          ep.status = 'running'; ep.error = null; ctx.save();
          for (let attempt = 1; attempt <= 3; attempt++) {
            try {
              const source = await this.engine.download(job.sourceId, ep.vid);
              inside(this.store.root, path.relative(this.store.root, source));
              if (!validMP4(source)) throw new Error('视频文件结构校验失败');
              const dest = this.file(ctx, job, ep);
              fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
              inside(this.store.root, path.relative(this.store.root, dest));
              const tmp = inside(this.store.root, path.relative(this.store.root, dest + '.part'));
              fs.copyFileSync(source, tmp); fs.renameSync(tmp, dest);
              ep.status = 'done'; ep.size = fs.statSync(dest).size; ep.error = null; break;
            } catch (error) {
              if (['ENOSPC', 'EDQUOT', 'EACCES', 'EROFS'].includes(error.code)) {
                ep.status = 'pending';
                ep.error = '视频文件写入失败，请检查磁盘空间和目录权限';
                pauseQueue(ep.error);
                break;
              }
              ep.error = String(error.message).slice(0, 180);
              if (error.blocked) {
                ep.status = 'pending';
                pauseQueue(ep.error);
                break;
              }
              if (error.retryAt) {
                retryAt = Math.max(retryAt, error.retryAt);
                resumeFrom = Math.min(resumeFrom, index);
                ep.status = 'pending';
                break;
              }
              ep.status = 'failed';
              if (!active() || retryAt || error.retryable === false || attempt === 3) break;
              await delay(800 * attempt);
              if (!active() || retryAt) break;
            }
          }
          job.done = job.episodes.filter(e => e.status === 'done').length; ctx.save();
        }
      };
      await Promise.all([worker(), worker()]);
      if (active() && retryAt) {
        const wait = Math.max(0, retryAt - Date.now());
        job.error = `红果单集接口返回空响应，将于 ${new Date(retryAt).toLocaleTimeString('zh-CN')} 重试`;
        ctx.save();
        this.cooldown = new AbortController();
        try { await this.waitForSource(wait, this.cooldown.signal); }
        finally { this.cooldown = null; job.error = null; }
        if (active()) {
          retryAt = 0;
          cursor = resumeFrom;
          await worker();
          if (active() && retryAt)
            pauseQueue('红果单集接口仍返回空响应，队列已暂停。请稍后继续，已下载的分集会保留。');
        }
      }
      const complete = this.reconcile(ctx, job);
      if (!complete && job.status === 'running') job.status = job.done ? 'partial' : 'failed';
      if (!complete && !job.error && job.episodes.some(ep => ep.status === 'failed')) job.error = '部分集数失败，可重试补集';
    } catch (error) {
      job.error = String(error.message).slice(0, 180);
      if (error.blocked) {
        for (const other of Object.values(ctx.state.jobs)) if (['running', 'queued'].includes(other.status)) other.status = 'paused';
      } else if (job.status === 'running') job.status = job.done ? 'partial' : 'failed';
    } finally { ctx.save(); }
  }
}
