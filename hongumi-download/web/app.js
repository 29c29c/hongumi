const $ = selector => document.querySelector(selector);
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const labels = { new: '未下载', queued: '排队中', running: '下载中', partial: '部分完成', done: '已下载', failed: '失败', paused: '已暂停', cancelled: '已取消' };
const collectionLabels = { WISH: '想看', DOING: '在看', DONE: '看过', ON_HOLD: '搁置', DROPPED: '抛弃' };
let csrf, state = {}, page = 1, selected = new Set(), busy = false, requestVersion = 0, taskId = null, noticeTimer;
function notice(message, error = false) {
  $('#notice').textContent = message; $('#notice').classList.toggle('error', error); $('#notice').hidden = false;
  clearTimeout(noticeTimer); noticeTimer = setTimeout(() => $('#notice').hidden = true, error ? 10000 : 4500);
}
async function api(route, data) {
  const response = await fetch(route, { method: data ? 'POST' : 'GET', headers: { 'X-Local-Token': csrf,
    ...(data ? { 'Content-Type': 'application/json' } : {}) }, body: data ? JSON.stringify(data) : undefined });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || '操作失败'); return result;
}
function selectionState() {
  $('#selection').textContent = `已选 ${selected.size} 部`;
  $('#download-selected').disabled = busy || selected.size === 0;
  $('#clear-selection').disabled = busy || selected.size === 0;
  const eligible = (state.items || []).filter(i => i.downloadStatus !== 'done' && /^\d{10,30}$/.test(i.sourceId));
  $('#select-page').checked = eligible.length > 0 && eligible.every(i => selected.has(i.id));
  $('#select-page').indeterminate = !$('#select-page').checked && eligible.some(i => selected.has(i.id));
}
const date = value => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '尚未同步';
function render() {
  $('#login-panel').hidden = !!state.user; $('#library').hidden = !state.user;
  $('#account').innerHTML = state.user ? `<span>${escape(state.user.username)}</span><button id="logout">退出账号</button>` : '';
  if (!state.user) return;
  $('#sync-info').textContent = `${state.origin} · 最近同步 ${date(state.syncedAt)}${state.error ? ' · 同步失败，当前为上次完整片单：' + state.error : ''}`;
  $('#stat-total').textContent = state.collectionTotal;
  $('#stat-done').textContent = state.completed; $('#stat-active').textContent = state.active;
  $('#results').innerHTML = state.items?.length ? state.items.map(item => {
    let cover = ''; try { const u = new URL(item.cover); if (u.protocol === 'https:') cover = u.href; } catch {}
    const disabled = item.downloadStatus === 'done' || !/^\d{10,30}$/.test(item.sourceId);
    const progressing = ['running', 'queued'].includes(item.downloadStatus);
    const action = progressing ? 'pause' : 'download';
    const actionLabel = progressing ? '暂停' : item.downloadStatus === 'done' ? '已下载' : item.done ? '补齐缺集' : ['paused', 'failed', 'cancelled'].includes(item.downloadStatus) ? '继续 / 重试' : '下载整剧';
    return `<article class="collection-row" data-id="${escape(item.id)}" data-source="${escape(item.sourceId)}"><label class="check"><input class="row-select" type="checkbox" aria-label="选择 ${escape(item.title)}" ${selected.has(item.id) ? 'checked' : ''} ${disabled ? 'disabled' : ''}></label>${cover ? `<img class="cover" src="${escape(cover)}" alt="" referrerpolicy="no-referrer" loading="lazy">` : '<div class="cover cover-placeholder" aria-hidden="true">短剧</div>'}<div><h2 class="row-title">${escape(item.title)}</h2><p class="row-meta">${escape(collectionLabels[item.status])} · ${item.episodeCount} 集</p><p class="row-meta" title="${item.collectedAtSource === 'created' ? '创建收藏时记录' : '旧收藏时间来自历史回填，不保证为准确首次收藏时间'}">收藏于 ${escape(date(item.collectedAt))}${item.collectedAtSource === 'created' ? '' : ' · 历史回填'}</p>${item.error ? `<p class="row-error">${escape(item.error)}</p>` : ''}</div><div class="row-state"><span class="state-tag ${escape(item.downloadStatus)}">${escape(labels[item.downloadStatus])}</span><div class="progress">${item.done} / ${item.total} 集</div></div><div class="row-actions"><button data-action="${action}" ${disabled || busy ? 'disabled' : ''}>${actionLabel}</button>${item.downloadStatus !== 'new' ? '<button class="text-button" data-action="details">分集进度</button>' : ''}${['queued', 'paused'].includes(item.downloadStatus) ? '<button class="text-button" data-action="cancel">取消任务</button>' : ''}</div></article>`;
  }).join('') : `<div class="empty"><h2>${state.collectionTotal ? '没有符合条件的短剧' : '你的本地片库，等待第一部收藏'}</h2><p>${state.collectionTotal ? '试试其他搜索词，或取消隐藏已下载。' : '在网站收藏短剧后，点击“刷新收藏”即可开始。'}</p></div>`;
  $('#pagination').innerHTML = `<button id="previous" ${state.page <= 1 ? 'disabled' : ''}>上一页</button><span>第 ${state.page} / ${state.pages} 页 · ${state.total} 部</span><button id="next" ${state.page >= state.pages ? 'disabled' : ''}>下一页</button>`;
  selectionState();
}
async function load() {
  const version = ++requestVersion;
  const query = new URLSearchParams({ page: String(page), q: $('#search').value, status: $('#status').value, hideDone: $('#hide-done').checked ? '1' : '0' });
  const result = await api('/api/state?' + query);
  if (version !== requestVersion) return;
  if (state.user?.id !== result.user?.id || state.origin !== result.origin) selected.clear();
  state = result; page = result.page || 1; render();
}
async function action(work) {
  if (busy) return; busy = true;
  const submit = $('#login-form button'); submit.disabled = true; submit.textContent = '正在处理…'; selectionState();
  try { await work(); await load(); }
  catch (error) { notice(error.message, true); await load().catch(() => {}); }
  finally { busy = false; submit.disabled = false; submit.innerHTML = '登录并同步收藏 <span aria-hidden="true">→</span>'; render(); }
}
$('#login-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = new FormData(event.target);
  const credentials = { origin: form.get('origin'), email: form.get('email'), password: form.get('password') };
  event.target.elements.password.value = '';
  action(async () => { await api('/api/login', credentials); localStorage.setItem('hongumi-website', credentials.origin); credentials.password = ''; notice('已登录，收藏列表已读取'); });
});
$('#account').addEventListener('click', event => { if (event.target.closest('#logout')) action(async () => {
  await api('/api/logout', {}); selected.clear(); taskId = null; $('#task-dialog').close(); notice('已退出，旧账号队列已暂停');
}); });
$('#sync').addEventListener('click', () => action(async () => { await api('/api/sync', {}); selected.clear(); notice('收藏已同步'); }));
let searchTimer;
function filter() { selected.clear(); page = 1; load().catch(e => notice(e.message, true)); }
$('#search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(filter, 250); });
$('#status').addEventListener('change', filter); $('#hide-done').addEventListener('change', filter);
$('#select-page').addEventListener('change', event => { for (const item of state.items || []) if (item.downloadStatus !== 'done' && /^\d{10,30}$/.test(item.sourceId))
  event.target.checked ? selected.add(item.id) : selected.delete(item.id); render(); });
$('#clear-selection').addEventListener('click', () => { selected.clear(); render(); });
$('#download-selected').addEventListener('click', () => { if (!confirm(`将选中的 ${selected.size} 部短剧加入本机下载队列？`)) return;
  action(async () => { const result = await api('/api/enqueue', { ids: [...selected] }); selected.clear(); notice(`已加入 ${result.count} 部短剧`); }); });
for (const [id, operation] of [['pause-all', 'pause'], ['resume-all', 'resume']]) $(('#' + id)).addEventListener('click', () => action(async () => {
  await api('/api/control', { action: operation }); notice(operation === 'pause' ? '已暂停派发，正在下载的单集结束后停下' : '队列已继续');
}));
$('#results').addEventListener('change', event => { const row = event.target.closest('.collection-row'); if (!row || !event.target.matches('.row-select')) return;
  event.target.checked ? selected.add(row.dataset.id) : selected.delete(row.dataset.id); selectionState(); });
async function showTask() {
  if (!taskId) return;
  const task = await api('/api/task?sourceId=' + encodeURIComponent(taskId));
  if (!taskId) return;
  $('#task-title').textContent = task.title;
  $('#task-episodes').innerHTML = `<p class="muted">${escape(task.folder)} · ${task.done} / ${task.expected} 集${task.error ? ' · ' + escape(task.error) : ''}</p>` +
    (task.episodes.length ? task.episodes.map(ep => `<div class="episode">第 ${ep.number} 集<span>${ep.status === 'done' ? '已下载' : ep.status === 'running' ? '下载中' : ep.status === 'failed' ? '失败' : '待下载'}${ep.error ? ' · ' + escape(ep.error) : ''}</span></div>`).join('') : '<p class="muted">等待获取分集目录。</p>');
}
$('#results').addEventListener('click', event => {
  const button = event.target.closest('button[data-action]'), row = event.target.closest('.collection-row'); if (!button || !row) return;
  const operation = button.dataset.action;
  if (operation === 'details') { taskId = row.dataset.source; showTask().then(() => $('#task-dialog').showModal()).catch(e => notice(e.message, true)); return; }
  action(async () => { if (operation === 'download') { const result = await api('/api/enqueue', { ids: [row.dataset.id] }); notice(result.count ? '已加入下载队列' : '任务已存在或已完成'); }
    else await api('/api/control', { action: operation, sourceId: row.dataset.source }); });
});
$('#close-task').addEventListener('click', () => $('#task-dialog').close());
$('#task-dialog').addEventListener('close', () => taskId = null);
$('#pagination').addEventListener('click', event => { if (event.target.id === 'previous') page--; else if (event.target.id === 'next') page++; else return; load().catch(e => notice(e.message, true)); });
async function boot() {
  csrf = (await (await fetch('/api/bootstrap')).json()).csrf;
  try { $('#login-form').elements.origin.value = localStorage.getItem('hongumi-website') || ''; } catch {}
  await load();
  setInterval(() => { if (state.user && !busy) { load().catch(e => notice(e.message, true)); if (taskId) showTask().catch(() => {}); } }, 2500);
}
boot().catch(error => notice(error.message, true));
