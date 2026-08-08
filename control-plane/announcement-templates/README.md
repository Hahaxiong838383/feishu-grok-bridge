# 公告文案模板

由**控制面进程**读取（`lib/announcement-template-loader.mjs`），给事故通报、新手引导这类
「由运行时事件触发」的公告提供文案。校验规则全在 `lib/announcement-template.mjs`。

## 与 `release-announcements/` 的区别

| | 这里 | `release-announcements/`（仓根） |
|---|---|---|
| 是什么 | 「这类通报长什么样」 | 「这个契约版本上线要发什么」 |
| 命名 | `<templateId>.json`，跨版本反复用 | `<契约版本>.json`，一次性 |
| 谁读 | 控制面（aliyun-hk） | `ops/announce-release.mjs`（dev198） |

**这个目录必须留在 `control-plane/` 下**——控制面只 rsync `control-plane/` 子树，
放仓根生产上就是 ENOENT，而本地全绿。

## 红线：参数是受限类型，不是字符串

只支持 `enum` / `timestamp` / `duration` / `integer`，**自由文本一律拒绝**。

理由不是洁癖：这条路径是平台主动推送、用户无法拒收。一旦允许调用方塞任意字符串，
一条异常消息、一段用户输入就可能被拼进推给所有人的卡片里。调用方给的是
「哪个时刻、多少毫秒、第几个」，**不是「显示什么字」**。

想加自由文本参数——先想清楚它的值可能来自哪里，多半不该加。

## 三条静默截断（写文案前先看）

控制面 `normalizeAnnouncement` 会按长度**静默截断**，不报错：

| 字段 | 上限 |
|---|---|
| `title` | 40 |
| `purpose` | 100 |
| `expectedEffect` | 120 |

算长度要按**渲染后**算：`timestamp` 展开成 `2026-08-08 09:59（北京时间）` 约 22 字符，
`duration` 展开成 `1 小时 3 分 20 秒` 最长约 14 字符。`incident-recovered` 的 `purpose`
带**两个** timestamp，渲染后约 73 字符——余量只剩二十几字，加字前先按最长形态数一遍。

别靠肉眼数：`test/announcement-template-loader.test.mjs` 里那条「一个字都不许被静默截断」
拿真 store 跑最长形态再逐字对撞，超一个字就红。

## 模板不许自带 `announcementId` 和 `audience`

两者都由触发器给，`validateTemplate` 会拒。前者必须由**事件身份**推出才能保证重跑不重发；
后者是「发给谁」的判断，事故通报的受众得由中断当时的实际情况算出来，不能冻在文案文件里。

## `incident-recovered` 的四件事由需求原文定死

H-0080 原文要求卡片「讲清什么时候断的、断了多久、影响了什么、现在是否已恢复」。
四件事各由一条断言守着（`卡面覆盖需求原文的四件事`）。**改文案时四条都得继续过**——
尤其别把「什么时候断的」省掉：恢复时刻减去时长能算出起点，但那是让用户做算术。

## `incident-recovered` 为什么不带站点名

站点（dev198 / Mini）对用户是零价值信息，甚至制造困惑——用户不知道也不需要知道
自己的 Bot 跑在哪台机器上。文案纪律是**说人话、不写内部黑话**。

站点信息不是丢了，它在 `announcementId`（`incident.<site>.<中断开始时刻>`）和日志里，
排查时查得到。**用户可见文案与排查证据是两个受众，不要混为一谈。**
