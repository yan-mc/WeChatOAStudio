import { defineTool } from '@deepseek-ai/dsh-tools';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as bridge from './bridge-client.js';
import { launch, waitForBridge, dataDirectoryOf } from './launcher.js';
import { registerArticleTools } from './article-tools.js';
import { registerSkill } from './skill.js';

export const name = 'wechat-oa';
// skills 通过 ctx.inject 可选获取：profile 没装 skill provider 时插件仍正常加载，
// 只是不注册自带 skill。tools 是必需的。
export const inject = ['tools'];

const here = dirname(fileURLToPath(import.meta.url));

/**
 * 应用安装根目录：既可以是官方免安装包（含 app/win-unpacked），
 * 也可以是本仓库（含 repo/）。默认与本插件仓库同级。
 */
const DEFAULT_BASE = join(here, '..', '..');

/** 允许在 cordis.patch.yml 的 config 中覆盖的字段及其默认值。 */
const CONFIG_DEFAULTS = {
  baseDirectory: '',
  launchTimeoutMs: 90_000,
  callTimeoutMs: 180_000,
};

/** 解析当前生效的配置（未知字段忽略，非法值回退默认）。 */
function settings(config) {
  const raw = config && typeof config === 'object' ? config : {};
  const base = typeof raw.baseDirectory === 'string' && raw.baseDirectory.trim()
    ? raw.baseDirectory.trim()
    : DEFAULT_BASE;
  const positive = (value, fallback) =>
    (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback);
  return {
    baseDirectory: base,
    launchTimeoutMs: positive(raw.launchTimeoutMs, CONFIG_DEFAULTS.launchTimeoutMs),
    callTimeoutMs: positive(raw.callTimeoutMs, CONFIG_DEFAULTS.callTimeoutMs),
  };
}

/** 读取桥接信息，失败时带出可执行的建议。 */
async function info(config) {
  const { baseDirectory } = settings(config);
  return bridge.readBridgeInfo(dataDirectoryOf(baseDirectory));
}

/** 业务对象的精简呈现，避免把整份 HTML 正文塞进上下文。 */
function summarize(value, { draftPreview = false } = {}) {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => summarize(item, { draftPreview }));
  if (typeof value !== 'object') return value;
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === 'html' || key === 'content') {
      output[`${key}Chars`] = typeof item === 'string' ? item.length : 0;
      if (draftPreview && typeof item === 'string') output[`${key}Preview`] = item.slice(0, 400);
      continue;
    }
    if (typeof item === 'string' && item.length > 600) {
      output[key] = `${item.slice(0, 600)}…（共 ${item.length} 字）`;
      continue;
    }
    output[key] = Array.isArray(item) ? item.slice(0, 20) : item;
  }
  return output;
}

function text(value) {
  return [{
    type: 'text',
    text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
  }];
}

export async function apply(ctx, config) {
  // ---------------------------------------------------------------- 启动与状态
  ctx.tools.register(defineTool({
    name: 'wechat_launch',
    description:
      '启动 WeChatOAStudio 桌面应用并等待其本地桥接就绪。应用未运行时其余 wechat 工具都会失败，需要先用它启动。',
    parameters: {
      relaunch: {
        type: 'boolean',
        description: '为 true 时先关闭已在运行的应用再启动。仅在桥接连不上时使用。',
      },
      fromSource: {
        type: 'boolean',
        description: '为 true 时用 repo/node_modules 下的 Electron 从源码启动，而不是免安装包。',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          launched: { type: 'boolean', required: true },
          pid: { type: 'number' },
          executable: { type: 'string', required: true },
          dataDirectory: { type: 'string', required: true },
          port: { type: 'number' },
          message: { type: 'string', required: true },
        },
      },
      render: (_args, value) => text(value.message),
    },
    async execute(args) {
      const { baseDirectory, launchTimeoutMs } = settings(config);
      const dataDirectory = dataDirectoryOf(baseDirectory);

      if (args.relaunch === true) {
        try {
          const current = await info(config);
          process.kill(current.pid, 'SIGTERM');
          await new Promise((resolve) => setTimeout(resolve, 4_000));
        } catch {
          /* 没有运行中的实例 */
        }
      } else {
        try {
          const current = await info(config);
          await bridge.probe(current);
          return {
            launched: false,
            pid: current.pid,
            executable: '(已在运行)',
            dataDirectory,
            port: current.port,
            message: `应用已经在运行（pid ${current.pid}，端口 ${current.port}）。`,
          };
        } catch {
          /* 未就绪，走正常启动 */
        }
      }

      const started = await launch(baseDirectory, { isSource: args.fromSource === true });
      await waitForBridge(async () => bridge.probe(await info(config)), launchTimeoutMs);
      const current = await info(config);
      return {
        launched: true,
        pid: current.pid ?? started.pid,
        executable: started.file,
        dataDirectory,
        port: current.port,
        message: `应用已启动（pid ${current.pid ?? started.pid}，端口 ${current.port}）。首次使用需要在弹出的窗口里用微信扫码登录公众号。`,
      };
    },
  }));

  ctx.tools.register(defineTool({
    name: 'wechat_status',
    description: '查看 WeChatOAStudio 是否在线、当前公众号、已登录账号列表。不修改任何数据。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          online: { type: 'boolean', required: true },
          version: { type: 'string' },
          port: { type: 'number' },
          activeAccountId: { type: 'string' },
          accounts: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: true,
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string' },
                status: { type: 'string' },
              },
            },
          },
          message: { type: 'string', required: true },
        },
      },
      render: (_args, value) => text(value.message),
    },
    async execute() {
      try {
        const current = await info(config);
        const health = await bridge.probe(current);
        const list = await bridge.accounts(current);
        const names = list.accounts.map((item) => `${item.name}（${item.id}）`).join('、') || '无';
        return {
          online: true,
          version: health.version,
          port: current.port,
          activeAccountId: list.activeAccountId || '',
          accounts: list.accounts.map((item) => ({
            id: item.id,
            name: item.name,
            status: item.status,
          })),
          message: `应用在线，端口 ${current.port}。当前公众号：${list.activeAccountId || '未选择'}。已登录：${names}。`,
        };
      } catch (error) {
        return { online: false, accounts: [], message: `应用未就绪：${error.message}` };
      }
    },
  }));

  // ---------------------------------------------------------------- 只读业务
  ctx.tools.register(defineTool({
    name: 'wechat_read',
    description:
      '读取当前公众号的数据：草稿、已发表、素材、模板、数据统计、留言与私信。只读取，不修改公众号。长正文只返回字数。',
    parameters: {
      what: {
        type: 'string',
        required: true,
        enum: ['drafts', 'draft', 'published', 'materials', 'templates', 'stats', 'workspace', 'comments', 'messages'],
        description:
          'drafts=草稿列表；draft=单篇草稿（需 draftId）；published=已发表；materials=素材库；templates=模板与任务；stats=数据分析；workspace=工作台快照；comments=留言；messages=私信。',
      },
      draftId: { type: 'string', description: 'what=draft 时的草稿编号。' },
      withBody: { type: 'boolean', description: 'what=draft 时是否附带正文开头预览。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          what: { type: 'string', required: true },
          count: { type: 'number' },
          value: { type: 'string', required: true },
        },
      },
      render: (_args, value) => text(value.value),
    },
    async execute(args) {
      const current = await info(config);
      const map = {
        drafts: ['content.drafts', {}],
        draft: ['content.getDraft', { draftId: args.draftId }],
        published: ['content.published', {}],
        materials: ['content.materials', {}],
        templates: ['workspace.get', {}],
        stats: ['data.get', {}],
        workspace: ['workspace.get', {}],
        comments: ['interaction.get', { section: 'comments' }],
        messages: ['interaction.get', { section: 'messages' }],
      };
      const [action, payload] = map[args.what];
      if (args.what === 'draft' && !args.draftId) throw new Error('what=draft 需要同时提供 draftId');
      const raw = await bridge.invoke(current, action, payload);
      const value = args.what === 'templates'
        ? { templates: raw.templates, tasks: raw.tasks, shortcuts: raw.shortcuts }
        : raw;
      const summarized = summarize(value, {
        draftPreview: args.what === 'draft' && args.withBody === true,
      });
      const count = Array.isArray(summarized) ? summarized.length : undefined;
      return {
        what: args.what,
        ...(count === undefined ? {} : { count }),
        value: JSON.stringify(summarized, null, 2),
      };
    },
  }));

  // ---------------------------------------------------------------- 写操作
  ctx.tools.register(defineTool({
    name: 'wechat_action',
    description:
      '在当前公众号执行一个写操作：保存草稿、维护模板/运营任务/资讯来源。发表文章与删除数据默认拒绝，必须在作者明确要求后传 authorApproved=true。',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: [
          'content.saveDraft',
          'template.save',
          'template.delete',
          'task.save',
          'task.toggle',
          'task.run',
          'run.stop',
          'source.save',
          'source.delete',
          'shortcut.save',
          'memory.save',
          'publication.submit',
          'content.deleteDraft',
        ],
        description:
          '要执行的接口。publication.submit=发表（危险）；content.deleteDraft/template.delete/source.delete=删除（危险）。',
      },
      payload: {
        type: 'string',
        description: '该接口的业务参数，JSON 字符串。例如保存草稿 {"draft":{"title":"…","content":"…"}}。留空表示 {}。',
      },
      authorApproved: {
        type: 'boolean',
        description: '作者是否已明确授权这次危险写操作。只有作者本人在对话中明确要求时才可置 true。',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', required: true },
          ok: { type: 'boolean', required: true },
          value: { type: 'string', required: true },
        },
      },
      render: (_args, value) => text(value.value),
    },
    async execute(args) {
      const dangerous = new Set([
        'publication.submit',
        'content.deleteDraft',
        'template.delete',
        'source.delete',
      ]);
      if (dangerous.has(args.action) && args.authorApproved !== true) {
        throw new Error(
          `接口 ${args.action} 会写入公众号或删除数据。请先得到作者明确同意，再用 authorApproved=true 重新调用。`,
        );
      }
      let payload = {};
      if (args.payload && args.payload.trim()) {
        try {
          payload = JSON.parse(args.payload);
        } catch {
          throw new Error('payload 必须是合法 JSON 字符串');
        }
      }
      const current = await info(config);
      const result = await bridge.invoke(current, args.action, payload, {
        allowDangerous: args.authorApproved === true,
      });
      return {
        action: args.action,
        ok: true,
        value: JSON.stringify(summarize(result), null, 2),
      };
    },
  }));

  // ---------------------------------------------------------------- 写稿链路
  // 搜索与写稿用 DSH 自己的 web_search / 模型；这里只接应用的本地能力。
  registerArticleTools(ctx, {
    config,
    info,
    invoke: (current, action, payload, options) => bridge.invoke(current, action, payload, options),
  });

  // ---------------------------------------------------------------- 自带 skill
  // skills 服务通过 ctx.inject 可选获取；没有该服务时只跳过 skill 注册。
  ctx.inject(['skills'], (scoped) => {
    scoped.effect(() => registerSkill(scoped, (message) => {
      const logger = scoped.logger;
      if (typeof logger?.warn === 'function') logger.warn(message);
    }));
  });
}