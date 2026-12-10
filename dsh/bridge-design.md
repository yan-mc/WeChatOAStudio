# 桥接与插件设计

## 为什么走桥接而不是改业务代码

WeChatOAStudio 的业务全部收敛在 `electron/workspace.cjs` 的 `workspace.handle(action, accountId, payload)`：
77 个 action 分两类，`mp.*`（微信平台读写）和 `ops.*`（模板、任务、草稿编辑、数据）。

主进程只把它暴露给渲染进程，且校验来源：

```js
// electron/main.cjs
if (!mainWindow || event.sender !== mainWindow.webContents
  || event.senderFrame !== mainWindow.webContents.mainFrame
  || !event.senderFrame.url.startsWith('mp-ops://app/')) {
  return { ok: false, message: '请求来源无效' };
}
```

因此外部进程**不能**直接调 IPC。两个可选方案：

1. **改渲染进程** —— 在页面里注入一个客户端，等于给它加攻击面，且要处理 CSP（`connect-src 'none'`）。
2. **加本机桥接** —— 在主进程内开回环 HTTP，复用同一份 `workspace.handle`。

选 2。原因：不新增权限，每条 action 仍然过原校验；不改前端；桥接可独立开关。

## 桥接实现

`electron/bridge.cjs`，在 `main.cjs` 的 `loadURL` 之后启动：

- `http.createServer` 监听 `127.0.0.1:0`（系统分配空闲端口）
- 生成 32 字节随机 token，写 `<userData>/dsh-bridge.json`
- 校验来源 IP 必须是回环，token 用定长比较
- 关闭时删除该文件

接口：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 应用名、版本、当前是否允许危险操作 |
| GET | `/accounts` | 与 `accounts:list` 同样的账号快照 |
| GET | `/actions` | 危险/禁用的 action 名单 |
| POST | `/invoke` | `{ action, payload, accountId?, allowDangerous? }` |

`--no-dsh-bridge` 可关闭桥接。

### 三层限制

1. **FORBIDDEN** —— 登录、登出、保存/清除凭据，以及会弹原生窗口的 `publication.window`、
   `content.openEditor` 等，一律不开放。这类操作需要人在界面前。
2. **DANGEROUS** —— `publication.submit`、`content.deleteDraft`、`content.deleteMaterial`、
   `template.delete`、`source.delete`、`task.delete`、`interaction.deleteConversation` 等，
   默认拒绝；请求体显式 `allowDangerous: true` 才放行，且只对该次请求生效
   （用 `try/finally` 复位，避免状态泄漏）。
3. **业务校验** —— 原 `workspace.handle` 自身的参数与账号校验全部保留。

## 插件实现

`plugin/dsh-wechat-oa/`，标准 DSH Host bundle：

```
package.json      dsh.bundle.patch 指向 cordis.patch.yml；peerDeps 声明 @deepseek-ai/dsh-tools
cordis.patch.yml  insert 一行 wechat-oa
index.js          apply(ctx, config) 注册 4 个工具
bridge-client.js  读 dsh-bridge.json，带 token 调回环 HTTP
launcher.js       spawn 应用；清除 ELECTRON_RUN_AS_NODE；等桥接就绪
locale/{en,zh}.json  插件标题与描述
docs/DETAIL.md   插件详情页
icon.svg         图标
```

配置项（可在 `cordis.patch.yml` 的 `config` 覆盖）：

| 字段 | 默认 | 说明 |
|---|---|---|
| `baseDirectory` | 插件目录的上一级 | 含 `app/` 或 `repo/` 的那一层 |
| `launchTimeoutMs` | 90000 | 等桥接就绪的上限 |
| `callTimeoutMs` | 180000 | 单次业务调用上限 |

### 工具返回的处理

`wechat_read` 用 `summarize()` 把 `html`/`content` 换成长度统计（可选带 400 字预览），
避免一份草稿正文把上下文撑满。列表最多返回 20 条。

这符合 DSH 的工具设计原则：有界输出 + 用标识符回取详情。

## 遇到的坑

1. **`ELECTRON_RUN_AS_NODE=1`** —— 从 DSH 的 shell 启动应用时会继承该变量，
   Electron 退化为纯 Node，界面不出、进程秒退。`launcher.js` 与启动器都显式删除它。
2. **`--user-data-dir` 带空格** —— 用字符串拼接传参会把路径截断。
   必须自己加引号：`--user-data-dir="...`。
3. **构建链** —— 本机没有 npm，`desktop:pack` 脚本内部的 `npm run build` 会失败。
   改为直接调 `electron-builder cli.js --win --dir`；原生模块 `better-sqlite3` 需要
   `electron-builder install-app-deps` 针对 Electron 45 重编译。
4. **边界检查** —— 仓库有 `scripts/check-community-boundary.cjs`，新增源码文件必须登记进
   `scripts/community-boundary.json` 的 `allowedSourceFiles`，否则 build 直接失败。
5. **DSH schema DSL** —— `defineTool` 的 `parameters`/`output.schema` 是自定义 DSL：
   `required` 写在**属性上**（`{ type:'string', required:true }`），不是对象层级的数组。
   写成 `required: [...]` 会报 `schema.required is not supported`。
6. **插件依赖** —— 插件从 app.asar 解析 `@deepseek-ai/*` 由 DSH Loader 负责；
   声明 `peerDependencies` 即可，不要 `import z from '@deepseek-ai/schemastery'`
   （profile 里解析不到时插件直接加载失败）。配置校验改为手写。

## 复现构建

```powershell
# 依赖
cd repo
node <pnpm.mjs> install
node <pnpm.mjs> exec electron-builder install-app-deps   # 原生模块对 Electron
node <pnpm.mjs> run build                                 # 前端 + 边界检查
node node_modules/electron-builder/cli.js --win --dir     # 打包出 release/win-unpacked
```

把 `repo/release/win-unpacked` 复制到 `app/win-unpacked` 即可。

## 验证记录

- 官方包 SHA256 与 `SHA256SUMS.txt` 一致。
- 从源码与打包版分别启动，`data/roaming/dsh-bridge.json` 正确写出，`%APPDATA%` 无新增目录。
- `content.drafts` 返回 3 篇真实草稿，`content.published` 返回 8 篇，数据来自真实公众号。
- `publication.submit`（无 `allowDangerous`）被桥接拒绝；`authorApproved=false` 被插件拒绝。
- 非 JSON payload 被拒绝。
- 插件在 DSH profile 中 `application: applied`，无 diagnostics。