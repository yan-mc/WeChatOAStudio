---
name: wechat-oa
description: Use when writing, editing, or publishing WeChat Official Account (公众号) articles through the WeChatOAStudio desktop app. Covers the 8 wechat_* tools, the draft pipeline (search, write, illustrate, template, save), image rules, and the approval boundary for publishing.
whenToUse: The user asks for a 公众号 article, wants to edit or schedule a draft, or asks what the wechat_* tools can do.
---

# 公众号工作台（WeChatOAStudio）

本 skill 说明 `wechat_*` 工具的用法，以及一篇公众号文章从选题到存草稿的完整链路。

## 一、能力分工（先理解这个，否则会用错）

应用自带一个 Bot，由它自己的模型驱动。本插件把环节拆开，让**本对话当前选的模型**来写：

| 环节 | 谁来做 | 为什么 |
|---|---|---|
| 搜网页、读来源 | 本对话的 `web_search` / `web_fetch` | DSH 已有，不必重复 |
| 写正文、标题、摘要 | 本对话当前模型 | 避免在应用里另配 API Key |
| 判断图片是否合适 | 本对话当前模型（需图像输入） | 同上 |
| 图片下载、校验、转 PNG、存盘 | 应用 | 需要它的确定性检查与目录 |
| 套用模板版式 | 应用 | 复用范文样式 |
| 上传素材、存微信草稿箱 | 应用 | 必须走微信登录会话 |

**关键结论**：不要指望 `wechat_*` 工具替你搜索或写稿。搜索用 DSH 工具，写作用你自己的推理。
应用侧只提供它不可替代的那几件事。

## 二、八个工具

### 启动与状态

**`wechat_launch`** — 启动应用并等待桥接就绪。其余工具在它成功前都会失败。
- `relaunch: boolean` — 先关掉已运行的实例再启动。仅在桥接连不上时用。
- `fromSource: boolean` — 用 `repo/node_modules` 的 Electron 从源码启动，而不是免安装包。

**`wechat_status`** — 查是否在线、端口、当前公众号、已登录账号。只读，无参数。
返回 `online` 为 false 时说明应用没开，不要继续调其他工具。

**`wechat_read`** — 读取公众号数据。只读。
- `what`（必填）：`drafts` | `draft` | `published` | `materials` | `templates` | `stats` | `workspace` | `comments` | `messages`
- `draftId`：`what=draft` 时必填
- `withBody`：`what=draft` 时是否带正文开头预览

长正文会被压成字数（`htmlChars` / `contentChars`），列表最多 20 条。
要改某一篇先 `what=draft` 读出结构，再动手写。

### 写稿链路

**`wechat_image_candidates`** — 把网页上找到的图片登记为候选，返回 `img_xxx` 编号。
- `items`（必填，数组）：每条 `{ imageUrl（必填）, title?, sourcePage? }`，顺序决定编号顺序
- `query?`：这批图的主题，便于日后追溯

只登记，**不下载、不审核**。登记后你还需要看图（见下）。

**`wechat_image_save`** — 确认一张图并落地到本地目录。
- `imageId`（必填）：候选编号
- `topic`（必填）：这张图对应的段落内容
- `approved`（必填）：**你是否真的看过这张图并认为可用**
- `note?`：你看图后的说明，会成为图片说明文字

应用会下载原图、校验编码与尺寸、旋转校正、统一转 PNG、按内容哈希存盘。
`approved=false` 表示否决，会记入拒绝记录，不用于正文。

**必须实际看图**。如果你的模型不支持图像输入，不要假装审核通过 —— 告诉作者需要换支持视觉的模型，
或者让作者自己确认。

**`wechat_render_article`** — Markdown → 公众号样式 + 模板版式。只渲染，不保存。
- `markdown`（必填）：正文。图片写 `![](oa-image:img_xxx)`
- `templateId?`：模板编号或名称；省略用默认模板
- `imageIds?`：正文实际用到的图片编号

返回 `html`、`htmlChars`、`imageCount`、`template`。用来检查版式与配图数量是否对，
以及确认图片确实嵌进去了（返回的 html 里应有 `data-oa-image-id`）。

**`wechat_save_draft`** — 保存到微信草稿箱。**真实写入**。
- `title`（必填）：≤64 字
- `digest?`：摘要，≤120 字
- `markdown?` 或 `html?`：二选一，至少给一个
- `templateId?`、`imageIds?`：同渲染

内部顺序是：渲染 → 上传图片到微信素材库 → 保存。**上传这步不可跳过**，
因为微信只接受它自己的图片地址，直接传本地图会返回 `200002 参数错误`。

### 其他写操作

**`wechat_action`** — 维护模板、任务、来源、快捷指令；以及发表和删除。
- `action`（必填）：见下表
- `payload?`：该接口的 JSON 字符串
- `authorApproved?`：危险操作必填 true

| action | 用途 | 需要授权 |
|---|---|---|
| `content.saveDraft` | 保存草稿（复用界面保存路径） | 否 |
| `template.save` / `task.save` / `task.toggle` / `task.run` / `run.stop` / `source.save` / `shortcut.save` / `memory.save` | 维护配置 | 否 |
| `template.delete` / `source.delete` / `content.deleteDraft` | 删除 | **是** |
| `publication.submit` | 发表文章 | **是** |

## 三、完整流程

```
1  wechat_launch                  启动（或 wechat_status 确认已在线）
2  wechat_read what="templates"   看有无可套模板，记下 id/name
3  web_search "主题"              找资料
4  web_fetch <权威来源>            读正文、发布时间、原始出处
5  （写正文：标题 + 摘要 + Markdown）
6  wechat_image_candidates items=[…]   从来源页取图登记
7  （看图：图片实际内容是否符合这段）
   wechat_image_save imageId=… topic=… approved=true note=…
8  wechat_render_article markdown=… imageIds=[…]   核对版式
9  wechat_save_draft title=… digest=… markdown=… imageIds=[…]
10 （作者确认后再发表）
   wechat_action action="publication.submit" authorApproved=true
```

## 四、写正文的约定

- **标题** ≤64 字；**摘要** ≤120 字，是读者在列表里看到的那句。
- 正文用 Markdown：`##` 小标题、`>` 引用、`**加粗**`、`-` 列表。
- 插图位置直接写 `![](oa-image:img_xxx)`，**不要**写外链图片地址（会被拒绝）。
- 一篇 1500～2000 字的推文通常配 2～4 张图，放在对应段落附近。
- 事实要能追到来源。不要把搜索摘要当成已读全文；区分已核实事实、观点、未证实消息。
- 除非作者要求，不要擅自加免责声明、水印或品牌标语。

## 五、配图规则（容易踩坑）

1. **先登记再落地再引用**，顺序不能反。
2. `imageUrl` 必须是可直接访问的图片地址（https）。部分站点会拒绝应用的 User-Agent
   （已知 Wikimedia 会返回 400），换图源即可，不要反复重试同一张。
3. 落地后返回的 `markdown` 字段就是可直接粘进正文的那一行。
4. 保存草稿时图片会自动上传微信素材库；**不要**手动改成本地路径。
5. 封面自动取正文第一张图。想指定别的封面，目前请用应用界面的编辑器。

## 六、授权边界（重要）

- **保存草稿不需要 `authorApproved`** —— 它可回退，应用界面里保存也只是普通操作。
- **发表、删除必须 `authorApproved=true`**，且只有作者在当前对话里明确要求「发」时才可置 true。
  你自己判断「写得不错可以发」不足以构成授权。
- 发表仍受微信限制：可能要求管理员扫码或触发发送保护。最终以微信回执为准，
  不要在工具返回后立刻断言「已发布成功」，先查 `wechat_read what="published"` 核对。
- 定时任务只在应用运行期间执行。

## 七、出错了怎么办

| 现象 | 原因 | 处理 |
|---|---|---|
| 「应用未就绪」 | 应用没开，或启动时带 `--no-dsh-bridge` | `wechat_launch` |
| 「图片来源返回 HTTP 400」 | 站点拒绝应用的 UA | 换图源 |
| 「请使用…返回的真实图片编号」 | 用了自己编的编号 | 重新 `wechat_image_candidates` |
| 保存草稿返回 `200002` | 正文图片还不是微信地址 | 用 `wechat_save_draft` 而不是自己拼 html |
| 「该操作会写入公众号」 | 危险操作缺授权 | 向作者确认后用 `authorApproved=true` |
| 启动后无窗口 | 继承了 `ELECTRON_RUN_AS_NODE=1` | 用仓库里的 `launchers/启动 WeChatOAStudio.ps1` |

## 八、边界

- 应用关闭后所有工具失效。
- 应用里的配图视觉审核仍用它自己的模型；本链路走的是 DSH 模型审核 + 应用的确定性校验。
- 本仓库为自用分支，不与上游 `tswawa/WeChatOAStudio` 同步。