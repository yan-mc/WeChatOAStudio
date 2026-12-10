# WeChat Official Account studio

把 [WeChatOAStudio](https://github.com/tswawa/WeChatOAStudio) 社区版的内置 Bot 能力接到本对话里：
在这个对话中启动应用、读取公众号数据、保存草稿与维护模板/任务。

## 它解决什么

WeChatOAStudio 原本要求你在它自己的窗口里用一个内置 Bot（默认名「小微」）来写稿和操作。
那套 Bot 用的是它自己配置的模型接口，和本对话的模型是两套。

装上这个插件后，应用的业务能力改为经一个本机桥接暴露给本对话：
这里的模型直接调用 `wechat_*` 工具，操作同一份公众号会话和数据。

## 工具

| 工具 | 作用 |
|---|---|
| `wechat_launch` | 启动应用并等待桥接就绪。`relaunch` 重启用，`fromSource` 从源码启动。 |
| `wechat_status` | 查看是否在线、端口、当前公众号、已登录账号。只读。 |
| `wechat_read` | 读取草稿、单篇草稿、已发表、素材、模板、数据统计、留言、私信。只读。 |
| `wechat_action` | 保存草稿、维护模板/任务/来源/快捷指令。发表与删除需 `authorApproved=true`。 |

## 前置条件

1. 应用本体已装在本目录：官方免安装包解压在 `app/win-unpacked`，或用本仓库的 `repo/`。
2. 应用已登录公众号（首次需要在弹出的窗口里扫码）。
3. 应用版本包含 `electron/bridge.cjs`（本仓库已含；官方 0.3.15 原包没有）。

## 桥接怎么工作

应用启动时在主进程内监听 `127.0.0.1` 的随机端口，把端口与随机 token 写到
`<安装目录>/data/roaming/dsh-bridge.json`。插件读这个文件后带 token 调用：

- `GET /health` 健康检查
- `GET /accounts` 已登录公众号
- `POST /invoke` `{ action, payload, accountId?, allowDangerous? }`

桥接不新增权限：每个 `action` 仍然走应用原有的 `workspace.handle` 校验。
三个限制是有意为之：

- 只听回环地址，并校验 token，外部机器连不上。
- 登录、登出、凭据相关接口不开放。
- 发表、删除、群发一类写操作默认拒绝，需要显式 `authorApproved`。

## 限制

- 需要应用保持运行。关闭应用后桥接消失，工具会报「未就绪」。
- 发表仍受微信自身限制：可能要求管理员扫码或触发发送保护，最终以微信回执为准。
- 配图视觉审核要用支持图像输入的模型；这与本对话所用模型无关，由应用内的 Bot 设置决定。
- 定时任务只在应用运行期间执行。

## 典型用法

```
先 wechat_launch 启动应用，再 wechat_status 确认公众号已登录。
wechat_read(what="drafts") 看草稿箱，
wechat_action(action="content.saveDraft", payload="{\"draft\":{\"title\":\"…\",\"content\":\"…\"}}") 存新草稿。
```

发表务必先读回草稿确认标题、摘要、封面，再向作者确认后
`wechat_action(action="publication.submit", authorApproved=true)`。