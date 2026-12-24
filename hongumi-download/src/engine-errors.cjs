'use strict';
// Never send a third-party exception, URL, device identifier or header over IPC.
function engineFailure(error, blocked, guard, action) {
  const code = error?.code || '';
  if (blocked || error?.backoff || [401, 403, 429, 444].includes(error?.status) ||
      [401, 403, 429, 110001, 110002, 110003].includes(error?.businessCode) ||
      /SECURITY|LOGIN|AUTH|BLOCK|COOLDOWN/i.test(code) ||
      /429|403|验证|登录|风控|熔断|冷却/.test(error?.message || ''))
    return { error: '上游限流、验证或授权受限，请稍后手动继续', blocked: true };
  if (code === 'PLAYBACK_EMPTY_RESPONSE' || code === 'PLAYBACK_CIRCUIT_OPEN') {
    return {
      error: '红果单集接口返回空响应，暂时无法获取视频',
      retryAt: Math.max(Date.now() + 30000, guard.openUntil || 0),
    };
  }
  if (code === 'DEVICE_REGISTRATION_FAILED')
    return { error: '红果服务初始化失败，请检查网络后继续', blocked: true };
  if (code === 'BUSINESS_REJECTED')
    return { error: '红果未提供本集播放信息', retryable: false };
  if (['ENOSPC', 'EDQUOT', 'EACCES', 'EROFS'].includes(code))
    return { error: '本地缓存写入失败，请检查磁盘空间和目录权限', blocked: true };
  if (/^(EAI_AGAIN|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT)$/.test(code) || /超时/.test(error?.message))
    return { error: '红果连接失败或超时，请检查网络' };
  return { error: action === 'episodes' ? '红果分集目录不可用，请从网站同步收藏' : '本集视频获取或处理失败，请稍后重试' };
}
module.exports = { engineFailure };
