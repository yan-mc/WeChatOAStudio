// 把本插件自带的 skill 注册到 DSH 的 skill 目录。
//
// DSH 的 skill 注册接口是 ctx.skills.register({ name, description, content, ... })。
// 注册要求同步发生在插件 apply 期间，因此这里用 readFileSync 读 SKILL.md，
// 把 YAML frontmatter 解析成 description / whenToUse，正文作为 content。
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const SKILL_FILE = join(here, 'skills', 'wechat-oa', 'SKILL.md');

/** 解析 `---` 包裹的简单 YAML frontmatter（只用 key: value，够本 skill 用）。 */
function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!match) return { fields: {}, body: text.trim() };
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z][A-Za-z0-9]*):\s*(.*)$/.exec(line);
    if (!pair) continue;
    fields[pair[1]] = pair[2].trim();
  }
  return { fields, body: match[2].trim() };
}

/**
 * 同步读取并注册 skill。任何问题都只记警告，不影响插件其余功能。
 * @param ctx 插件上下文，需带 skills 服务
 * @param warn 警告输出函数
 * @returns 注销函数（供 ctx.effect 持有）
 */
export function registerSkill(ctx, warn) {
  if (!ctx.skills || typeof ctx.skills.register !== 'function') {
    warn?.('skills 服务不可用，跳过 skill 注册');
    return () => {};
  }
  let raw;
  try {
    raw = readFileSync(SKILL_FILE, 'utf8');
  } catch (error) {
    warn?.(`读取 skill 文件失败，跳过注册：${error.message}`);
    return () => {};
  }
  const { fields, body } = parseFrontmatter(raw);
  const name = fields.name;
  if (!name || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    warn?.(`skill 名称不合法：${name}`);
    return () => {};
  }
  if (!fields.description) {
    warn?.('skill 缺少 description，跳过注册');
    return () => {};
  }
  try {
    return ctx.skills.register({
      name,
      description: fields.description,
      ...(fields.whenToUse ? { whenToUse: fields.whenToUse } : {}),
      content: body,
      source: 'plugin:@yan-mc/dsh-wechat-oa',
      invocation: { modelInvocable: true, userInvocable: true },
      resourceBase: { kind: 'directory', path: dirname(SKILL_FILE) },
    });
  } catch (error) {
    warn?.(`skill 注册失败：${error.message}`);
    return () => {};
  }
}