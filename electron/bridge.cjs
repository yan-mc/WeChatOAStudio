// DSH 桥接层：在应用主进程内开一个仅本机回环可访问的 HTTP 端点，
// 把已有的受限 IPC 业务（workspace:invoke / accounts:*）原样暴露给 DeepSeek Harness。
//
// 设计原则：
//  - 只监听 127.0.0.1，随机端口，写入 <userData>/dsh-bridge.json 供客户端读取。
//  - 每次请求必须携带随机 token；token 与端口只在本地文件中，不出网。
//  - 不新增业务权限：所有 action 仍走 workspace.handle / accountService 的既有校验。
//  - 危险写操作（发布、群发、删除）默认拒绝，需显式 allowDangerous 打开。
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { writeFileSync, unlinkSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');

const BRIDGE_FILE = 'dsh-bridge.json';

// 写操作里必须由作者单独授权的部分。保存草稿不算：它是可回退的中间产物，
// 应用界面里保存草稿也只需一次点击确认，不像发表那样不可撤回。
const DANGEROUS = new Set([
  'publication.submit',
  'content.deleteDraft',
  'content.deleteMaterial',
  'interaction.deleteConversation',
  'task.delete',
  'source.delete',
  'shortcut.delete',
  'template.delete',
  'memory.delete',
  'chat.session.delete',
]);

// 需要单独路由到 ops 服务扩展接口的动作；不走 workspace.handle。
const EXTENSION = new Set([
  'article.imageCandidates',
  'article.imageStore',
  'article.render',
  'article.saveDraft',
]);

// 完全不允许通过桥接调用的接口：登录/登出/凭据，以及会打开原生窗口的交互。
const FORBIDDEN = new Set([
  'accounts:login',
  'accounts:logout',
  'accounts:save-login',
  'accounts:forget-login',
  'publication.window',
  'content.openEditor',
  'content.openPublish',
  'income.open',
  'settings.account',
  'settings.members',
  'app:open-url',
  'app:open-external',
]);

function createBridge({ dataDirectory, accountService, opsService, workspace, getWindow }) {
  const token = randomBytes(32).toString('hex');
  let server = null;
  let port = 0;
  let file = null;

  const accountIdOf = (requested) => requested
    || accountService.snapshot().activeAccountId
    || null;

  // 业务分发：action 名称与命令不区分大小写，形如 "content.drafts"。
  async function dispatch(action, accountId, payload) {
    if (typeof action !== 'string' || !action) throw new Error('缺少 action');
    if (FORBIDDEN.has(action)) throw new Error(`该接口不通过桥接开放：${action}`);
    if (DANGEROUS.has(action) && !allowDangerous) {
      throw new Error(`该操作会写入公众号或删除数据，需显式开启 allowDangerous 后再执行：${action}`);
    }
    const id = accountIdOf(accountId);
    if (!id) throw new Error('尚未登录任何公众号，请先在应用里扫码登录');
    if (action.startsWith('accounts:')) {
      throw new Error('账号管理请直接在应用界面操作');
    }
    if (EXTENSION.has(action)) {
      const p = payload && typeof payload === 'object' ? payload : {};
      switch (action) {
        case 'article.imageCandidates':
          return opsService.imageCandidates(id, p.items, p.query);
        case 'article.imageStore':
          return opsService.imageStore(id, p);
        case 'article.render':
          return opsService.renderArticleBody(id, p);
        case 'article.saveDraft':
          return opsService.saveArticleDraft(id, p);
        default:
          throw new Error(`未知的扩展接口：${action}`);
      }
    }
    // workspace.* / ops.* 统一走 workspace.handle（它内部已区分 mp 与 ops 两套服务）。
    return workspace.handle(action, id, payload && typeof payload === 'object' ? payload : {});
  }

  let allowDangerous = false;

  function reply(res, status, body) {
    const data = Buffer.from(JSON.stringify(body), 'utf8');
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': data.length,
      'Cache-Control': 'no-store',
    });
    res.end(data);
  }

  function authorized(req) {
    const header = req.headers.authorization || '';
    const value = header.startsWith('Bearer ') ? header.slice(7) : (req.headers['x-dsh-token'] || '');
    if (value.length !== token.length) return false;
    // 定长比较，避免时序侧信道
    let diff = 0;
    for (let i = 0; i < token.length; i += 1) diff |= value.charCodeAt(i) ^ token.charCodeAt(i);
    return diff === 0;
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) { reject(new Error('请求体过大')); req.destroy(); return; }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(chunks.length ? Buffer.concat(chunks) : Buffer.alloc(0)));
      req.on('error', reject);
    });
  }

  async function handle(req, res) {
    try {
      // 仅接受本机回环来源
      const remote = req.socket.remoteAddress || '';
      if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) {
        reply(res, 403, { ok: false, error: '仅允许本机访问' });
        return;
      }
      if (!authorized(req)) {
        reply(res, 401, { ok: false, error: 'token 无效' });
        return;
      }
      const url = new URL(req.url, 'http://127.0.0.1');
      const route = url.pathname;

      if (route === '/health') {
        reply(res, 200, { ok: true, value: { app: 'WeChatOAStudio Community', version: '0.3.15', allowDangerous } });
        return;
      }
      if (route === '/accounts') {
        const snap = accountService.snapshot();
        reply(res, 200, { ok: true, value: snap });
        return;
      }
      if (route === '/actions') {
        reply(res, 200, { ok: true, value: { dangerous: [...DANGEROUS], forbidden: [...FORBIDDEN] } });
        return;
      }
      if (route === '/invoke' && req.method === 'POST') {
        const raw = await readBody(req);
        let body;
        try { body = JSON.parse(raw.toString('utf8') || '{}'); } catch { throw new Error('请求体必须是 JSON'); }
        const { action, accountId, payload, allowDangerous: allow } = body;
        const previous = allowDangerous;
        if (allow === true) allowDangerous = true;
        try {
          const value = await dispatch(action, accountId, payload);
          reply(res, 200, { ok: true, value });
        } finally {
          allowDangerous = previous;
        }
        return;
      }
      reply(res, 404, { ok: false, error: '未知接口' });
    } catch (error) {
      const message = error && error.message ? error.message : '操作失败';
      reply(res, 200, { ok: false, error: message, code: error?.code || null });
    }
  }

  return {
    get port() { return port; },
    get token() { return token; },
    get file() { return file; },
    async start() {
      server = http.createServer((req, res) => { void handle(req, res); });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
      });
      port = server.address().port;
      file = join(dataDirectory, BRIDGE_FILE);
      mkdirSync(dataDirectory, { recursive: true });
      writeFileSync(file, JSON.stringify({
        ok: true,
        port,
        token,
        pid: process.pid,
        dataDirectory,
        updatedAt: new Date().toISOString(),
      }, null, 2), 'utf8');
      return { port, file };
    },
    async stop() {
      if (server) await new Promise((resolve) => server.close(resolve));
      server = null;
      if (file) { try { unlinkSync(file); } catch { /* 文件可能已不存在 */ } }
    },
  };
}

module.exports = { createBridge };