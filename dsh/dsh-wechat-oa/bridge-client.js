// WeChatOAStudio 本地桥接客户端：读取运行时写下的 dsh-bridge.json，调用其 loopback HTTP 接口。
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const HEALTH_TIMEOUT = 5_000;
const CALL_TIMEOUT = 180_000;

export class BridgeError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'BridgeError';
    this.code = code || 'BRIDGE_ERROR';
  }
}

/** 读取应用写下的桥接接入信息。 */
export async function readBridgeInfo(dataDirectory) {
  const file = join(dataDirectory, 'dsh-bridge.json');
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    throw new BridgeError(
      `没有找到桥接信息文件：${file}。通常表示应用未启动，或启动时带了 --no-dsh-bridge。`,
      'BRIDGE_NOT_READY',
    );
  }
  let info;
  try {
    info = JSON.parse(text);
  } catch {
    throw new BridgeError(`桥接信息文件损坏：${file}`, 'BRIDGE_FILE_INVALID');
  }
  if (!info || typeof info.port !== 'number' || typeof info.token !== 'string') {
    throw new BridgeError(`桥接信息文件字段不完整：${file}`, 'BRIDGE_FILE_INVALID');
  }
  return { ...info, file };
}

async function request(info, path, { method = 'GET', body, timeout = CALL_TIMEOUT } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${info.port}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${info.token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new BridgeError('桥接请求超时，公众号操作可能仍在后台进行，请用状态查询确认结果。', 'BRIDGE_TIMEOUT');
    }
    throw new BridgeError(
      `无法连接桥接端口 ${info.port}：应用可能已关闭。${error.message}`,
      'BRIDGE_UNREACHABLE',
    );
  } finally {
    clearTimeout(timer);
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new BridgeError(
      `桥接返回 HTTP ${response.status}${payload?.error ? `：${payload.error}` : ''}`,
      'BRIDGE_HTTP_ERROR',
    );
  }
  if (!payload || typeof payload !== 'object') {
    throw new BridgeError('桥接返回了无法解析的响应。', 'BRIDGE_BAD_RESPONSE');
  }
  return payload;
}

/** 探测桥接是否在线。 */
export async function probe(info) {
  const payload = await request(info, '/health', { timeout: HEALTH_TIMEOUT });
  if (!payload.ok) throw new BridgeError(payload.error || '健康检查失败', 'BRIDGE_UNHEALTHY');
  return payload.value;
}

/** 读取已登录公众号。 */
export async function accounts(info) {
  const payload = await request(info, '/accounts', { timeout: HEALTH_TIMEOUT });
  if (!payload.ok) throw new BridgeError(payload.error || '读取公众号失败', 'BRIDGE_ACTION_FAILED');
  return payload.value;
}

/**
 * 调用一个应用业务接口。
 * @param info 桥接信息
 * @param action 形如 content.drafts 的接口名
 * @param payload 业务参数
 * @param options.allowDangerous 是否允许发表、删除一类的写操作
 */
export async function invoke(info, action, payload = {}, options = {}) {
  const body = { action, payload };
  if (options.accountId) body.accountId = options.accountId;
  if (options.allowDangerous === true) body.allowDangerous = true;
  const result = await request(info, '/invoke', { method: 'POST', body });
  if (!result.ok) {
    throw new BridgeError(result.error || `接口 ${action} 执行失败`, result.code || 'BRIDGE_ACTION_FAILED');
  }
  return result.value;
}