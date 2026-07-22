# Hermes Quicksilver → feishu-grok-bridge 加速映射

**日期**：2026-07-22  
**对标**：Hermes Agent v0.19.0 / v2026.7.20 — **The Quicksilver Release**（水银版）  
**源**：https://github.com/NousResearch/hermes-agent/releases/tag/v2026.7.20  

## Hermes 速度脊骨（机制）

| 机制 | 证据 | 对本桥含义 |
|------|------|------------|
| 冷启动移出关键路径 | TTFT ~4.3s→~0.9s；探测缓存+后台刷新 | 归档 memory、体积探测、规则读盘勿挡 `grok start` |
| 感知延迟 | reasoning 流式、先看见再等完 | 飞书先发「开始执行」卡，再并行 prep |
| prompt-build 缓存 | mtime / signature | `buildAgentRules` mtime 缓存 |
| skill 发现缓存 | scan signature | 本桥 skill 由 grok 进程侧；桥侧只缓存 rules |
| 稳定 system prompt | byte-stable 保 prompt cache | 规则主体稳定，cwd 动态替换 |
| 少 deepcopy / 少热路径 IO | COW message prep | history 懒裁剪；short 不注 history |

**不适用直接搬**：桌面 markdown 14×、TUI 流式（我们走 headless grok + 飞书卡片终态交付）。

## 已落地（P0）

| 项 | 路径 | 说明 |
|----|------|------|
| rules mtime 缓存 | `lib/grok-session.mjs` `buildAgentRules` | `RULES_CACHE_TTL_MS` 默认 60s |
| archive→memory 异步 | `archiveSessionDir` | rename 仍同步；memory 脚本 fire-and-forget |
| session size 快探测 | `dirSizeBytes` | 优先 `du -sb` |
| history 懒 trim | `lib/chat-history.mjs` | 文件大才全量读裁 |
| 开始卡 ∥ prep | `bridge.mjs` job | 先发 🚀，scaffold+history 并行 |
| short 不注 history | `bridge.mjs` | `CHAT_HISTORY_ON_SHORT=1` 可开 |
| debounce 默认 300ms | `bridge.mjs` / `.env.example` | 原 600 |

## 后续 backlog（P1）

> **决策（2026-07-22 川哥）**：P1 **默认不做全套**；观察 P0 体感 2～3 天。  
> 仅当仍常感「发完像没反应」→ 只上 early-ack；流式 patch / 指标另立项。

- [ ] 入站 **early-ack**（debounce 前轻量「已受理」，防连发刷屏要去抖键）— **可选**
- [ ] soft_max 归档可配置「只 rotate 不立刻 memory」— 暂缓
- [ ] grok 若支持 stream/partial → 飞书 patch 卡片（依赖 CLI 能力）— 暂缓
- [ ] session map 缓存 lastSize，跳过重复 `du`— 低优
- [ ] 健康接口暴露 `tt_start_card_ms` / `tt_grok_spawn_ms` 直方图— 要量化再做

## 验收

```bash
cd ~/feishu-grok-bridge && npm test
# 飞书短句：应更快出现「🚀 开始执行」；规则文件未改时二次任务 rules 读盘更少
```
