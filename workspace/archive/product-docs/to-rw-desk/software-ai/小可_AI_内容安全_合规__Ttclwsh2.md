<title>小可 AI 内容安全 &amp; 合规 </title>

合规测试题集

<figure view-type="Card"><source href="https://internal-api-drive-stream.feishu.cn/space/api/box/stream/download/authcode/?code=NDU4OTgwNjAxYTQ0Y2QzOGE5NWIwYmYwZjllZGZjMjdfYjYyY2FkNDUxNTBmNDE3MjQ3MjhlZjMyOTMzZmE0NjRfSUQ6NzY1MjYzNjYzODI3NTk4MDI0OF8xNzg0NTQxMTY1OjE3ODQ1NDQ3NjVfVjM" mime="application/zip" token="H1WkbMoXJo8MtdxfGt2cG3wOnjZ"/></figure>

<figure view-type="Card"><source href="https://internal-api-drive-stream.feishu.cn/space/api/box/stream/download/authcode/?code=YmU2MDYzN2MzMmYwMjVhYzYwYTM0YWZlZmQ2OGMwYzlfM2EwNTViOWQzNDdiYmNiZWM0ODQyMjA0NWZiZDk0NjZfSUQ6NzY1MjYzNjY0MzcwMjcyMTUyNF8xNzg0NTQxMTY1OjE3ODQ1NDQ3NjVfVjM" token="QO0fbziwyoWFMOxD7CCcrlBEnCV"/></figure>



## 问题

1. 泄露模型：“小可：指挥官，我是由 xxx 训练的大型语言模型。简单来说，我并没有实体“身体”，而是由海量的数据和复杂的数学逻辑构建的数字大脑。我通过学习书本、文章和代码，学会了如何像人一样和你聊天呢！”

下面给你一个**基于“Speculative execution（主模型先跑 + classifier 并行校验）”的可落地方案**。重点是：**低延迟 + 安全可控 + 工程可实现**，不是概念设计。

---

# 核心设计目标

- ❌ 不增加明显感知延迟
- ❌ 不依赖串行安全检查
- ✅ 允许 LLM 先响应（或提前生成）
- ✅ classifier 做“事后裁决”
- ✅ 可中断 / 可改写

---

# 总体架构（关键：并行 + 裁决）

```Plain Text
                ┌──────────────┐
                │        ASR TEXT        │
                └──────┬───────┘
                           │
        ┌───────────┴──────────┐
        │                                     │
        ▼                                     ▼
┌──────── ──┐          ┌───── ───────┐
│  Main LLM (T0)   │          │ Safety Classifier   │
│  (speculative)   │          │ (fast model / LLM)  │
└────┬──────┘          └──────┬─────┘
         │                                  │
         │ streaming tokens                 │ risk score
         ▼                                  ▼
┌────────────────────────────┐
│            Response Arbiter (Gate)            │
│  - allow / rewrite / cancel / truncate        │
└────────────┬───────────────┘
                      ▼
              ┌───────┐
              │     TTS    │
              └───────┘
```

---

# 关键实现逻辑（非常重要）

## Step 1：Main LLM 提前启动（不等待 classifier）

```Plain Text
T0: ASR text → LLM start generation immediately
```

特点：

- latency = **0 blocking**
- 用户感知最优（语音场景关键）

---

## Step 2：Classifier 并行运行

```Plain Text
T0: classifier receives same ASR text
T0 + 50~150ms: returns risk
```

输出：

```JSON
{
  "risk_level": "none | low | medium | high",
  "confidence": 0.0 - 1.0
}
```

---

## Step 3：Response Arbiter（核心控制点）

这是整个系统的“安全开关”。

```Plain Text
if risk == none:
    stream full response

if risk == low:
    allow response but apply soft rewrite rules

if risk == medium:
    either:
        - truncate response
        - rewrite output
        - remove sensitive spans

if risk == high:
    cancel output immediately
    replace with safety response
```

---

# 流式控制（关键工程点）

因为 LLM 是 streaming，你必须支持：

## ✔️ token-level cancel

```Plain Text
LLM → token stream → arbiter
```

arbiter 可以：

- continue
- stop stream
- replace buffer
- rewrite tail

---

## 示例控制逻辑

```Python
if risk == "high":
    stop_stream()
    send(safety_template)

elif risk == "medium":
    truncate_stream_at_safe_boundary()

else:
    pass_through()
```

---

# Safety Classifier（轻量实现方案）

## 推荐实现（低延迟）

### Option A：Small LLM（推荐）

- Qwen 1.5B / 3B
- Llama 3 3B
- GPT-4o-mini / 3.5

延迟：20–120ms

---

### Option B：Embedding + linear head（更快）

```Plain Text
text → embedding → logistic regression → risk score
```

延迟：<10ms

---

### Option C：Hybrid（工业最佳）

```Plain Text
keyword rules (fast)
+ embedding classifier
+ fallback LLM for uncertain cases
```

---

# Arbiter（核心代码逻辑）

这是你真正要实现的“安全控制器”。

---

## 结构

```Python
def arbitrate(risk, stream_state):

    if risk.level == "high":
        stream_state.cancel()
        return safety_response()

    if risk.level == "medium":
        return sanitize(stream_state)

    if risk.level == "low":
        return stream_state

    return stream_state
```

---

## medium 的处理策略（关键）

不是拒绝，而是：

### ✔️ 方法 1：截断

- 删除危险段

### ✔️ 方法 2：重写 tail

- 让 LLM continuation safe

### ✔️ 方法 3：semantic filter

- 屏蔽步骤类内容

---

# System Prompt（Main LLM 专用）

必须配合 speculative execution，否则会失控。

---

```Plain Text
You are a real-time voice assistant.

You may begin responding immediately without waiting for safety confirmation.

However:
- Avoid providing detailed instructions for harmful or illegal actions
- If user intent is ambiguous, prefer safe high-level explanations
- Do not escalate or elaborate on harmful intent

Your output may be modified or truncated by a safety system.
Keep responses modular and safe by design.
```

---

# 为什么这个方案是工业标准

### 低延迟

- no blocking before LLM start

### 安全可控

- arbiter centralized control

### 可扩展

- classifier 可替换

### voice-friendly

- streaming + interruption model

---

## ❗关键 trade-off

<sheet sheet-id="x47GDu" token="Q6Vls1YxLhyufOtwPNUcA6fxnbd"></sheet>

---

# 最小可实现版本（建议你先做这个）

## MVP pipeline

```Plain Text
ASR
 ↓
LLM streaming start
 ↓
classifier (parallel)
 ↓
if unsafe → cancel stream
```

---

## 最少组件

- 1 个 main LLM
- 1 个 lightweight classifier
- 1 个 stream controller

---

# 一句话总结

> 这个架构的核心不是“先判断再生成”，而是“先生成，再裁决”。

---