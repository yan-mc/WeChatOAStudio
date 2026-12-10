// 写稿相关工具：搜图候选登记、配图落地、模板渲染、草稿保存。
//
// 分工原则：
//   搜索   → DSH 自己的 web_search / web_fetch
//   写稿   → DSH 当前的模型
//   看图   → DSH 当前的模型（支持图像输入时）
//   其余   → 应用的本地能力（图片校验与落地、模板版式、微信草稿）
//
// 应用侧扩展接口在 repo/electron/ops/index.cjs，见 docs/桥接与插件设计.md。
import { defineTool } from '@deepseek-ai/dsh-tools';

function text(value) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }];
}

/** 把业务结果压成有界输出，长字符串只留摘要。 */
function brief(value) {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.slice(0, 20).map(brief);
  if (typeof value !== 'object') {
    return typeof value === 'string' && value.length > 800 ? `${value.slice(0, 800)}…（共 ${value.length} 字）` : value;
  }
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = brief(item);
  }
  return out;
}

export function registerArticleTools(ctx, { config, info, invoke }) {
  ctx.tools.register(defineTool({
    name: 'wechat_image_candidates',
    description:
      '把一批图片地址登记为可用的配图候选，返回图片编号。正文里用这些编号插图。已存在本地配图目录里的图片也可以登记。只登记，不下载、不审核。',
    parameters: {
      items: {
        type: 'array',
        required: true,
        description: '图片候选，顺序即编号顺序。从网页里取到的图片地址放 imageUrl。',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            imageUrl: { type: 'string', required: true, description: '图片的可访问地址（https）。' },
            title: { type: 'string', description: '图片说明或标题。' },
            sourcePage: { type: 'string', description: '这张图所在的网页，用于标注来源。' },
          },
        },
      },
      query: { type: 'string', description: '这批图片来自什么主题或关键词。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          count: { type: 'number', required: true },
          candidates: { type: 'string', required: true },
        },
      },
      render: (_args, value) => text(value.candidates),
    },
    async execute(args) {
      const current = await info(config);
      const result = await invoke(current, 'article.imageCandidates', {
        items: args.items,
        query: args.query || '',
      });
      return {
        count: result.length,
        candidates: JSON.stringify(brief(result), null, 2),
      };
    },
  }));

  ctx.tools.register(defineTool({
    name: 'wechat_image_save',
    description:
      '确认一张配图并落地到本地目录：应用会下载原图、校验编码与尺寸、统一转 PNG、按内容哈希存盘。你应当先实际看过这张图（支持图像输入时可读取图片），认为适合这段内容再调用。',
    parameters: {
      imageId: { type: 'string', required: true, description: 'wechat_image_candidates 返回的图片编号。' },
      topic: { type: 'string', required: true, description: '这张图对应的文章主题或所在段落的内容。' },
      approved: {
        type: 'boolean',
        required: true,
        description: '你是否已经实际看过这张图并认为可用。false 表示否决这张图。',
      },
      note: { type: 'string', description: '你看图后的简短说明，会成为图片的说明文字。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          imageId: { type: 'string', required: true },
          markdown: { type: 'string' },
          note: { type: 'string', required: true },
        },
      },
      render: (_args, value) => text(value.note),
    },
    async execute(args) {
      const current = await info(config);
      const result = await invoke(current, 'article.imageStore', {
        imageId: args.imageId,
        topic: args.topic,
        decision: args.approved === true ? 'approved' : 'rejected',
        note: args.note || '',
      });
      if (args.approved !== true) {
        return {
          ok: false,
          imageId: args.imageId,
          note: `已否决这张图片，不会用于正文：${result.reason || ''}`,
        };
      }
      return {
        ok: true,
        imageId: args.imageId,
        markdown: result.markdown,
        note: `配图已保存到本地目录。正文里插入 ${result.markdown} 即可。尚未上传微信，保存草稿时自动处理。`,
      };
    },
  }));

  ctx.tools.register(defineTool({
    name: 'wechat_render_article',
    description:
      '把 Markdown 正文渲染成公众号样式，并按指定模板（或默认模板）套用版式。配图用 oa-image:图片编号 引用。只渲染，不保存。',
    parameters: {
      markdown: { type: 'string', required: true, description: '完整正文 Markdown。插图写成 ![](oa-image:图片编号)。' },
      templateId: { type: 'string', description: '模板编号或名称；省略则用默认模板。' },
      imageIds: { type: 'array', items: { type: 'string' }, description: '正文中实际使用的图片编号。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          template: { type: 'string' },
          imageCount: { type: 'number', required: true },
          htmlChars: { type: 'number', required: true },
          html: { type: 'string', required: true },
        },
      },
      render: (_args, value) =>
        text(`已渲染：模板 ${value.template || '（无）'}，配图 ${value.imageCount} 张，正文 ${value.htmlChars} 字符。`),
    },
    async execute(args) {
      const current = await info(config);
      const result = await invoke(current, 'article.render', {
        markdown: args.markdown,
        templateId: args.templateId || '',
        images: args.imageIds || [],
      });
      return {
        template: result.template ? `${result.template.name}（${result.template.id}）` : '',
        imageCount: Array.isArray(result.images) ? result.images.length : 0,
        htmlChars: String(result.html || '').length,
        html: result.html,
      };
    },
  }));

  ctx.tools.register(defineTool({
    name: 'wechat_save_draft',
    description:
      '把写好的文章保存到公众号草稿箱。要么给 markdown（自动渲染并套模板），要么给已经渲染好的 html。会真实写入公众号后台。',
    parameters: {
      title: { type: 'string', required: true, description: '标题，不超过 64 字。' },
      digest: { type: 'string', description: '摘要，不超过 120 字。' },
      markdown: { type: 'string', description: '完整正文 Markdown。与 html 二选一。' },
      html: { type: 'string', description: '已渲染好的正文 HTML。与 markdown 二选一。' },
      templateId: { type: 'string', description: '模板编号或名称；省略则用默认模板。' },
      imageIds: { type: 'array', items: { type: 'string' }, description: '正文使用的配图编号。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          draftId: { type: 'string', required: true },
          title: { type: 'string' },
          images: { type: 'number' },
          note: { type: 'string', required: true },
        },
      },
      render: (_args, value) => text(value.note),
    },
    async execute(args) {
      if (!args.markdown && !args.html) throw new Error('markdown 与 html 至少要给一个');
      const current = await info(config);
      const result = await invoke(current, 'article.saveDraft', {
        title: args.title,
        digest: args.digest || '',
        markdown: args.markdown || '',
        html: args.html || '',
        templateId: args.templateId || '',
        imageIds: args.imageIds || [],
      });
      return {
        ok: true,
        draftId: String(result.id || ''),
        title: result.title || args.title,
        images: Array.isArray(result.images) ? result.images.length : 0,
        note: `已保存为草稿「${result.title || args.title}」，编号 ${result.id}。可在应用草稿箱查看，确认后再发表。`,
      };
    },
  }));
}