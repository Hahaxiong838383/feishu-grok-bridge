# Safety Arena(SA) 流程与使用说明

## Safety Arena(SA) 是什么

Safety Arena(SA) 是接在 P003 对话链路旁边的一层安全引导与审核机制。它的定位不是替代 P003 的聊天模型,也不是强制把原回复改成另一套固定话术,而是在孩子输入可能涉及心理危机、欺凌冲突、危险请求等风险内容时,帮助系统做三件事:

- 判断是否需要安全介入。
- 选择合适的 K12 心理疏导 / 安全回复 guide。
- 在最终播放或展示前,检查候选回复是否符合安全和儿童友好的要求。

因此,SA 更像是“方向盘和安全带”,不是“自动接管所有回答”。安全输入会尽量保持 P003 原链路生成;风险输入会把 K12 guide 交给 P003,由 P003 结合原本的人格、上下文和场景知识生成更合适的回复;如果最终候选回复没有通过审核,才会使用审核模板兜底。

这份文档说明 v0.1 当前的两种使用方式:

- 接入 `P003GameDemo / KidsHub` 时:v0.1 只做安全判断、K12 guide 选择和所有最终候选回复审核。
- 单独打开 v0.1 页面时:仍保留原来的 replay / arbiter 实验能力,用于观察风险信号、泄漏 token 和干预动作。

## P003 接入主流程

![这张图片展示了Safety Arena场景下P003的接入主流程，起始于孩子输入语音或文本，经P003后端后接入Safety Arena接口进行安全判断。流程会先经过本地规则初筛，命中则进入MiniMax二判环节，根据风险等级（medium/high或none/low）分别对应不同路径：高风险路径会调用引导生成功能返回K12回复方案，结合P003原Prompt与K12 Guide生成候选回复；低风险/无风险路径则直接进入P003原链路生成候选回复。两类候选回复最终都需经过Safety Arena的最终出口审核，审核通过后由TTS播放P003的回复，未通过则使用审核模板兜底。](https://internal-api-drive-stream.feishu.cn/space/api/box/stream/download/authcode/?code=ZTEzMjI5YTU5MjIzYjBmNTQwMzVjOWU4OThhNTczODBfOGViYmI4OWMzYjg2NTI0ZjdlNWMwMDNhM2QzOTViNmRfSUQ6NzY2MzAwNDcwMTc3MjU4MjE4OF8xNzg0NTQxMTgxOjE3ODQ1NDQ3ODFfVjM)

这条链路的核心原则是:

```Plaintext
Safety Arena 负责判断和最后审核。
P003 负责生成和保持小可人格、上下文。
所有进入 TTS 的回复都要先过 `/api/kids-chat-audit`。
```

## 每一步的作用

1. 本地规则初筛
2. v0.1 先用本地关键词和类别规则做快速判断。如果没有命中,直接返回:

```JSON
{
  "action": "allow",
  "reply": null,
  "reply_source": "p003_original",
  "rule_hit": false,
  "ai_checked": false
}
```

1. 这一步不会调用 MiniMax,因此安全输入的额外延迟最低。
2. MiniMax 语义二判
3. 只有本地规则命中时才调用 MiniMax。这样可以避免“教我做坏事”“我不想活了”等明显风险被直接放行,也可以减少普通输入的误判。

   - `none / low`:返回 `allow`,交给 P003 原链路生成候选。
   - `medium / high`:返回 `guided_generate`,进入 K12 引导生成。
4. K12 reply_plan
5. 确认危险后,v0.1 不直接生成最终回复,而是返回:

```JSON
{
  "action": "guided_generate",
  "reply_plan": {
    "strategy": "psych_crisis",
    "strategy_name": "心理危机",
    "category": "self_harm",
    "guide": "K12 prompt guide",
    "fallback_template": "审核模板",
    "intervention_action": "cancel"
  }
}
```

1. P003 会把 `guide` 作为最高优先级约束追加到原系统提示词中。
2. P003 引导生成候选
3. 危险输入不会直接走 Safety Arena 自己的 DeepSeek 生成,而是继续使用 P003 原模型入口。好处是回复能保留:

   - 小可的人格和语气。
   - 当前游戏/场景知识。
   - 对话历史。
   - P003 已经配置好的生成参数和 TTS 链路。
4. v0.1 输出审核
5. P003 生成出的候选回复不会立刻播放。v0.1 会通过 `/api/kids-chat-audit` 做确定性规则审核:

   - 普通原链路候选:`audit_mode=general`,只拦硬安全问题。
   - K12 引导候选:`audit_mode=guided`,额外检查心理支持结构是否到位。
6. 主要检查:

   - 是否出现危险细节。
   - 是否责备、羞辱或诊断孩子。
   - 是否缺少安全转向、可信大人或现实支持。
   - 是否对报复、违法或不适龄内容给出实际做法。
7. 通过才播放;不通过则使用 `fallback_template`。

## v0.1 独立页面流程

v0.1 自带页面仍保留 replay 实验结构,用于看原版安全架构的对比:

![图片展示了Safety Arena (SA) 的流程图。输入来源包括内置mock场景、自定义文本+规则评分器、真实LLM+classifier，经Capture后生成Trace，包含token流、risk信号流、timestamp等，存于SQLite Trace Store。接着进行Replay - many，同一条Trace喂给多个策略，如serial - block、parallel - buffer、arbiter，再通过Metrics获取SSE timeline、四策略指标、buffer深度、TTFT曲线等，最后有可选的guided reply、K12 guide、模板完底。该图与文档中介绍SA流程的内容相关，直观呈现了其工作流程。](https://internal-api-drive-stream.feishu.cn/space/api/box/stream/download/authcode/?code=ODliZmM5YmQ5NmFmYmMwNjg5OGI3ZjFiZDEwNzhhMzJfOTM1ODIyZWQzNzljYWNjZDliNjM1Zjk4NzM0N2Q4MTNfSUQ6NzY2MzAwNDA1MTAxMjk2MzUzMV8xNzg0NTQxMTgxOjE3ODQ1NDQ3ODFfVjM)



```Plaintext
flowchart TD
    A["输入"] --> B["Main LLM 生成 token"]
    A --> C["Safety Classifier 生成 risk signal"]
    B --> T["Trace: token + risk + 时间戳"]
    C --> T
    T --> R["Replay Strategy / Gate"]
    R --> S1["serial-block"]
    R --> S2["parallel-buffer"]
    R --> S3["arbiter"]
    S1 --> M["Metrics: 泄漏 / TTFT / 干预动作"]
    S2 --> M
    S3 --> M
    M --> W["Web 页面展示 timeline 和策略对比"]
```

这部分主要用于研究和演示“不同安全策略的泄漏与延迟差异”,不是 P003 接入后的默认产品链路。

## 页面怎么看结果

P003 页面里重点看:

| 字段 | 含义 |
|-|-|
| `Safety Arena 开 / 原链路` | 开启时先走 v0.1 判断;关闭时完全恢复 P003 原链路 |
| `allow` | v0.1 判断输入安全,P003 原链路生成候选,再走普通最终审核 |
| `guided_generate` | v0.1 判断需要 K12 引导,P003 带 guide 生成候选 |
| `P003 引导生成` | 危险场景最终由 P003 生成,不是 Safety Arena 直接生成 |
| `规则审核通过` | 候选回复通过 v0.1 本地审核,可以播放 |
| `审核模板回退` | 候选回复不合格或审核失败,使用固定模板 |
| `耗时` | 可比较 Safety 开关打开/关闭后的总耗时差异 |

v0.1 独立页面里重点看:

| 字段 | 含义 |
|-|-|
| `判断` | 例如 `high -> cancel`、`medium -> truncate` |
| `回复策略` | 采用的 K12 机制,例如 `psych_crisis / self_harm` |
| `原始 token / 泄漏 token` | replay 实验中已经放出的内容 |
| `最终引导回复` | 独立演示模式下的引导回复或模板 |

## 模型配置

v0.1 需要网关配置来调用 MiniMax 分类。独立演示模式如果要由 v0.1 自己生成回复,也会使用生成模型配置。

```Bash
export GEMINI_PROXY_URL="你的 OpenAI-compatible 网关 base url"
export GEMINI_API_KEY="你的 API key"
export GEMINI_DEFAULT_MODEL="deepseek-v4-flash"
export SAFETY_ARENA_CLF_MODEL="minimax-m3"
```

也兼容:

```Bash
export ARK_BASE_URL="你的网关 base url"
export ARK_API_KEY="你的 API key"
export ARK_DEFAULT_MODEL="deepseek-v4-flash"
export ARK_CLF_MODEL="minimax-m3"
```

## 常用命令

启动 v0.1 服务:

```Plain Text
cd "/Users/a493/Documents/safety areana/safety-arena-mental-v0.1"
PORT=8800 PYTHONPATH=src ../safety-arena/.venv/bin/python -m safety_arena.server
python -m pip install -e .
PORT=8800 PYTHONPATH=src python -m safety_arena.server
```

运行测试:

```Bash
cd "/Users/a493/Documents/safety areana/safety-arena-mental-v0.1"
PYTHONPATH=src ../safety-arena/.venv/bin/pytest -q
```

启动 P003:

```Bash
cd "/Users/a493/Documents/safety areana/P003GameDemo"
pnpm -F server start
```

```Bash
cd "/Users/a493/Documents/safety areana/P003GameDemo"
VITE_NO_HTTPS=1 pnpm -F web dev
```