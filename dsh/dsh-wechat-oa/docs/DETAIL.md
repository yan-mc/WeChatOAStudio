# WeChat Official Account studio

把 [WeChatOAStudio](https://github.com/tswawa/WeChatOAStudio) 社区版的能力接入本对话：
搜索资料、写稿、配图、套模板、存草稿，全部用本对话的模型完成。

## 与内置 Bot 的分工

应用自带一个 Bot，由它自己配置的模型驱动。装上本插件后，能力被拆开：

| 环节 | 由谁完成 |
|---|---|
| 网页搜索、读取来源 | 本对话的 `web_search` / `web_fetch` |
| 撰写正文、起标题、写摘要 | 本对话当前的模型 |
| 看图片、判断是否适合这段内容 | 本对话当前的模型（需支持图像输入） |
| 图片下载校验与本地落地 | 应用（编码/尺寸校验、转 PNG、内容哈希） |
| 套用文章模板版式 | 应用（复用范文的段落与样式） |
| 保存到微信草稿箱 | 应用（与界面手动保存同一路径） |

好处是不必再在应用里另填一套 API Key，写作用的是你现在选的模型。

## 工具

### 启动与读取

| 工具 | 作用 |
|---|---|
| `wechat_launch` | 启动应用并等待桥接就绪 |
| `wechat_status` | 查在线状态、当前公众号 |
| `wechat_read` | 读草稿/已发表/素材/模板/统计/留言/私信 |

### 写稿链路

| 工具 | 作用 |
|---|---|
| `wechat_image_candidates` | 把网页上找到的图片登记为候选，拿到图片编号 |
| `wechat_image_save` | 确认一张图并落地到本地目录，返回可插入的 Markdown |
| `wechat_render_article` | Markdown → 公众号样式 + 模板版式（只渲染） |
| `wechat_save_draft` | 保存到微信草稿箱（真实写入） |

### 其他写操作

| 工具 | 作用 |
|---|---|
| `wechat_action` | 维护模板/任务/来源；发表与删除需 `authorApproved=true` |

## 一条完整的写稿流程

```
1. wechat_launch / wechat_status          确认应用在线
2. web_search "实验室最新论文"              用 DSH 自己的搜索找资料
3. web_fetch <网页>                        读正文与原始出处
4. wechat_read what="templates"            看有没有可套用的模板
5. 写正文（当前模型）
6. wechat_image_candidates items=[...]     登记从网页里找到的图
7. 看图（当前模型有图像能力时）
   wechat_image_save imageId="img_…" approved=true topic="第二段：研究方法"
8. wechat_render_article markdown="…"      预览版式与图表数量
9. wechat_save_draft title="…" markdown="…"  存进草稿箱
10. 作者确认后再 wechat_action publication.submit authorApproved=true
```

配图在正文里用 `![](oa-image:img_xxx)` 引用，渲染和保存时自动换成真实微信图片地址。

## 前置条件

1. 应用本体已装好：`app/win-unpacked` 或本仓库 `repo/`。
2. 应用已登录公众号（首次需在弹出的窗口扫码）。
3. 应用版本包含 `electron/bridge.cjs` 与 `article.*` 扩展接口。

## 限制

- 需要应用保持运行，关闭后工具报「未就绪」。
- 保存草稿会真实写入公众号后台；发表还受微信自身限制（可能要求管理员扫码）。
- 配图必须先在应用里落地才能插入正文，不能直接写外链图片。
- 应用里的配图视觉审核仍用它自己的模型；本插件走的是 DSH 模型审核 + 应用的确定性校验。
- 定时任务只在应用运行期间执行。

## 安全边界

桥接只监听回环地址，每次请求带随机 token（存于 `data/roaming/dsh-bridge.json`）。
登录、登出、凭据接口不开放；发表、删除、群发默认拒绝，需要显式 `authorApproved`。
每个 action 仍然走应用原有的 `workspace.handle` 校验。