// 验证插件自带 skill 的解析与注册：不依赖 DSH runtime。
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const root = process.argv[2];
const mod = await import(pathToFileURL(join(root, 'plugin', 'dsh-wechat-oa', 'skill.js')).href);

const registered = [];
const fakeCtx = {
  skills: {
    register(def) {
      registered.push(def);
      return () => {};
    },
  },
};

const dispose = mod.registerSkill(fakeCtx, (m) => console.log('[warn]', m));
console.log('registered count:', registered.length);
if (registered.length !== 1) throw new Error('skill 未注册');

const s = registered[0];
console.log('name        :', s.name);
console.log('description :', s.description.slice(0, 90), '…');
console.log('whenToUse   :', s.whenToUse ? s.whenToUse.slice(0, 70) + '…' : '(none)');
console.log('source      :', s.source);
console.log('invocation  :', JSON.stringify(s.invocation));
console.log('resourceBase:', JSON.stringify(s.resourceBase));
console.log('contentChars:', s.content.length);
console.log('contentHead :', s.content.split('\n')[0]);

// 结构断言
const assert = (cond, msg) => { if (!cond) throw new Error('FAIL: ' + msg); };
assert(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s.name), 'name 必须是 kebab-case');
assert(s.description.length > 0, 'description 不能为空');
assert(s.content.length > 1000, 'content 太短，可能 frontmatter 没剥离干净');
assert(!s.content.startsWith('---'), 'content 不应包含 frontmatter');
assert(s.content.includes('wechat_launch'), 'content 应提到工具');
assert(s.invocation.modelInvocable === true && s.invocation.userInvocable === true, 'invocation 默认值');

// 所有 8 个工具都应出现在 skill 正文里
const tools = ['wechat_launch','wechat_status','wechat_read','wechat_action',
  'wechat_image_candidates','wechat_image_save','wechat_render_article','wechat_save_draft'];
for (const t of tools) assert(s.content.includes(t), `skill 应说明 ${t}`);

// dispoer 可用
assert(typeof dispose === 'function', 'registerSkill 应返回注销函数');
console.log('\nSKILL REGISTRATION OK');