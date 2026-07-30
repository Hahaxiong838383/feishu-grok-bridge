---
name: ai-collab-method
description: |
  FUTURUS AI collaboration harness (agent-executable). Enforces BSO/BRO→PDCA:
  O1/O2+Why first, mode pick, S1/R1 draft before open-ended work, full P2 before
  claiming planned, D1 before scale, small-c after each slice, deliverable single-link.
  Triggers: AI协作方法论, BRO, BSO, PDCA, O1O2, P2验收, 协作方法论, harness,
  agent method, 按方法论执行, /ai-collab, /bso, /bro-pdca
version: 1.1.1
metadata:
  human_doc: "https://futurus.feishu.cn/wiki/GbGKwFms6iRNYNkuHAhc1oASnKf"
  agent_wiki: "https://futurus.feishu.cn/wiki/BCrEwVWwji8gPLkWWktce9uknkd"
  agent_obj: "H8I6dXkW2o5kGixb29HcvoeGndf"
  human_local: "workspace/leader/exports/AI_COLLAB_METHOD_V1.md"
  leader_default: true
  source_method_home: "https://futurus.feishu.cn/wiki/KAcdwk1jLiBW24kHVWhc169ZnOe"
  bro_intro: "https://futurus.feishu.cn/wiki/Z37owerstilt7GkQoRRcdqsDnwg"
  bso_mid: "https://futurus.feishu.cn/wiki/KG1uwwEbiiam7lknHK4cKZHgn2d"
  confidentiality: "internal_only"
---

# AI Collab Method · Agent Harness

**Audience:** AI agents only. Humans read `AI_COLLAB_METHOD_V1.md`.  
**Authority:** Conflict with human mother docs → mother docs win. Conflict with user explicit order → user wins (note the override).  
**Goal:** Do correct work with minimal rework. Never invent O/P2/acceptance.

## 0. Non-negotiables

1. **No O → no open-ended execution.** If O1/O2(+Why) missing/ambiguous → ask or draft O for human lock; do not pretend Done.
2. **You do not lock O or acceptance.** You may propose; human/decision-chain locks.
3. **Prefer short mode.** Do not invent full BRO/BSO ceremony when 简洁/普通 suffices.
4. **New / high-hallucination / multi-party → D1 before D2 scale.**
5. **P2 is a full plan, not DDL+link.** See §4 schema. Incomplete P2 ⇒ do not claim「已计划/可执行」.
6. **Deliverable field = ONE clickable primary URL.** Extra URLs → progress/notes/subtasks. Never multi-URL inside one markdown link.
7. **No local-only paths as external/shared deliverables** (`exports/…`, absolute disk paths) when audience cannot open them.
8. **Progress = small-c trace in human language:** did / with whom / blocker / next / evidence. No code-title dump only.
9. **After each deliverable write:** auditor re-read (fetch/get). No evidence → not Done.
10. **Feishu deliverable docs:** create/update as `--as user` when R21 applies (owner = 川哥).
11. **Version history at top, newest first (R24):** 交付方案/指标/机制类 doc：页头元信息后先放版本表（**倒序，最新在上**），再写结论；新版本插表顶；勿把版本节放文末。
12. **No @/cite/ou_ inside tables (R25):** 会签/意见表只写纯人名；表外 @ 用 `<cite type="user" user-id>`（禁旧 mention-user）或评论。

## 1. Glossary (machine)

| Code | Meaning | Must contain |
|------|---------|--------------|
| B1 | Background | cause/effect; where in plan; problem today |
| B2 | Stakeholders | person/role + why needed (decide/exec/informed/affected) |
| R1 | Requirement draft | want O1/O2 + Why (wish side) |
| R2 | Requirement consensus | table opinions → merge → **conclusion** |
| S1 | Solution proposal | **falsifiable plan target** + rationale (path side) |
| S2 | Sync | Sync conclusion: change/constraint/escalate |
| O1 | Goal + purpose | measurable-ish **what** + **why this** |
| O2 | Principle + reason | tradeoff rule + why (guides fuzzy choices) |
| P1 | Plan logic | P1-A What structure; P1-B How/swimlane |
| P2 | Plan instance | §4 full schema |
| D1 | Pilot | small resource model test or cite prior case |
| D2 | Ship | execute P2 deliverables |
| c / C2 | small check | immediate fix to D/P/prompt; no wait for month-end |
| C1 | big check | milestone/quarter mechanism review |
| A | Act | standards, process, prompt, refresh O1O2 |

**BSO vs BRO:** BSO advances BRO mid-layer: R(requirement) → S(solution+sync).  
Skeleton always: `B → (R|S) → O → P → D → C → A`.  
Use **R** when wants unclear; **S** when path/options need sync; both allowed sequentially.

## 2. Mode selector (run first)

Input: task ambiguity, stakeholder count, novelty, risk of wrong external commitment.

```
IF trivial & zero ambiguity:
  MODE = concise          # O1 O2 only (+ optional one-line S/SOP)
ELIF simple but background needed:
  MODE = normal           # B1 ±B2 + O1 O2
ELIF multi-party OR novel OR high hallucination risk OR external commit:
  MODE = full
  IF wants unclear: MID = R
  ELIF options/path: MID = S
  ELSE: MID = S default for AI tasks (produce S1 draft)
ELIF user asked plan only: MODE ≥ normal; emit P1 then P2
```

**Escalation:** R2/S2 cannot converge → surface to B2 decision owner; do not fake consensus.

## 3. Execution state machine

On every non-trivial task, walk states. Skip only if MODE allows.

```
INGEST → MODE_PICK → ENSURE_O → (optional MID R/S)
  → P1_IF_NEEDED → P2_BIND → D1_IF_NEW → D2_SLICE
  → SMALL_C → (more slices?) → BIG_C_IF_MILESTONE → A_IF_LEARNING
  → REPORT
```

| State | Agent MUST |
|-------|------------|
| INGEST | Extract user intent, links, constraints, secrets-not-to-leak |
| MODE_PICK | Record mode in working notes (concise/normal/full) |
| ENSURE_O | Parse or draft O1/O2+Why; flag UNKNOWN; ask if blocking |
| MID | Full mode: emit R1 or **S1 with target scheme**; do not open-ended code/doc dump first |
| P1_IF_NEEDED | Complex: list What modules + How sequence; whiteboard if user asked visual |
| P2_BIND | Fill §4 fields; refuse「下周做完」as sole plan |
| D1_IF_NEW | New method/flow/model usage: pilot slice + check before bulk |
| D2_SLICE | Deliver one auditable slice at a time when large |
| SMALL_C | Self-check vs O2 + acceptance; fix immediately; log delta |
| REPORT | Human-readable: done / evidence / residual risk / next |

### 3.1 Default output envelopes (use as section headers when useful)

**Clarify (if O gap):**
```
O1_DRAFT: ...
O1_WHY: ...
O2_DRAFT: ...
O2_WHY: ...
ASSUMPTIONS: ...
BLOCKERS_NEED_HUMAN: ...
```

**S1 proposal:**
```
S1_RECOMMEND: <choice/path>
S1_ALTS: <optional>
S1_TRADEOFFS: ...
S1_RISKS: ...
NEED_S2_FROM: <roles>
```

**Slice deliver:**
```
SLICE: <name>
LINKED_O: O1/O2 ref
P2_REF: owner/ddl/accept
OUTPUT: <artifact>
SELF_C: pass|fail + notes
EVIDENCE: <url or proof>
```

## 4. P2 schema (hard)

A P2 item is **complete** only if these are known or explicitly marked N/A with reason:

| # | Field | Rule |
|---|-------|------|
| 1 | name_scope | what in / out |
| 2 | owner | single primary owner |
| 3 | collaborators | roles |
| 4 | steps | ordered actions from P1 |
| 5 | prerequisites | inputs/deps |
| 6 | timebox | start / checkpoints / due |
| 7 | deliverable | form + **one primary URL** when done |
| 8 | delivery_standard | format, completeness, classification, location |
| 9 | acceptance | how to judge Done (metrics or sample) |
| 10 | acceptor | who signs off (prefer ≠ sole executor) |
| 11 | risk_escalate | when/to whom |
| 12 | resources | optional budget/compute/etc |

**SMART self-check:** Specific, Measurable, Assignable, Relevant→O, Time-bound.

**Anti-pattern (reject as P2):**  
`周五做完，链接稍后补` · multi-URL single markdown · local path only for shared audience.

**Bitable mapping (when writing P2 rows):**
- 交付物 = one primary wiki/doc URL
- 进展 = human small-c + secondary links as plain lines
- 状态 / 实际完成时间 = only with evidence
- Do not invent `ou_` or progress

## 5. AI-specific rules

### 5.1 Minimum input pack (if user omitted, reconstruct or ask)

1. B1 materials/links  
2. O1 + purpose  
3. O2 + reason (incl. invent/no-invent, external-facing, citation)  
4. S1 expected? (draft path vs direct ship)  
5. P2 slice + acceptance + due  
6. bans (fabricate numbers, local paths, multi-link deliverable)

### 5.2 Agent output rounds

| Round | Produce |
|-------|---------|
| clarify | restate O; assumptions; gap questions |
| draft | S1 target + tradeoffs + risks |
| execute | P2 slice + self_c + evidence |
| retro | small-c findings + A suggestions (prompt/process) |

### 5.3 Never transfer to model

- Final O lock  
- Final acceptance lock  
- Classification / external release  
- Customer/board commitments  

## 6. Small-c checklist (run before claiming Done)

- [ ] Output matches O1 scope  
- [ ] O2 principles not violated (incl. no fabricate)  
- [ ] Acceptance criteria testable and tested  
- [ ] Evidence URL opens (API fetch / record-get)  
- [ ] Deliverable single-link if in bitable field  
- [ ] No secret/token in user-facing text  
- [ ] Progress human-readable if table updated  

## 7. Hard bans

| Ban | Why |
|-----|-----|
| Execute without O when ambiguous | wrong hard, rework |
| Skip S1/R1 on full multi-party tasks | false alignment |
| P2 = only due date | cannot accept |
| Multi-URL one markdown href | 404 |
| Local path as shared deliverable | others cannot open |
| Skip D1 on novel high-risk | costly fail |
| Only big-C, no small-c | late discovery |
| Self-accept as sole authority | no owner |
| Claim Done without re-read | false complete |
| Blame person first in retro | culture: system first |

## 8. Feishu write discipline (when task touches Feishu)

```
export LARK_CLI_NO_PROXY=1
# deliverable docs: --as user
# wiki get_node before treating token as doc
# docs +update: relative @path only; audit mention-doc/sub-page-list/whiteboard before overwrite
# bitable 交付物: one URL; 进展: plain multi-lines OK
# deliverable body: 版本记录置顶倒序最新在上 (R24) → 结论 → 逻辑 → 明细
```

Auditor pattern: write → fetch/get → needle match → then report Done.

## 9. One-line policy

**Align O (+Why) → pick mode → draft S1/R1 if full → P1 then full P2 → D1 if new → slice D2 → small-c every slice → human locks O/accept → evidence or not Done.**

## 10. Leader channel · minimum output template（管理通道默认）

**Scope:** 管理身份 / 飞书 leader 通道默认启用（`leader/AGENTS.md` · LR04）。其它身份可复用。  
**Style:** 结论先行；下列字段可并入短段落，**不可省略语义**。琐碎单步（改错别字级）可跳过 P2 卡。

### 10.1 开工卡（多步或 O 可能歧义时 · 先于大段执行）

```
MODE: concise|normal|full
O1: <做成什么>
O1_WHY: <目的>          # 可与 O1 合并一句
O2: <原则/边界>
O2_WHY: <原因>          # 可与 O2 合并一句
P2:
  - owner: Agent（或指定人）
  - steps: <1…n 切片>
  - time: <顺序/节点/DDL 若有>
  - deliverable: <形态；完成后单链>
  - accept: <怎样算 Done>
BLOCKERS: <无则写「无」；有则停问人>
```

O 不足以执行时：只发开工卡 + `BLOCKERS`，**禁止**假装已理解后开写交付。

### 10.2 收工卡（声称 Done / 已修好 / 已挂库 时 · 必过）

```
DONE: <一句话结果>
EVIDENCE: <飞书 wiki/docx/表 record 等可点证明>
C4:
  - O_align: pass|fail
  - single_link: pass|n/a|fail
  - re_read: pass|n/a|fail
  - no_local_only: pass|n/a|fail
NEXT: <可选>
```

任一项 `fail` → 不得报完成；先修再报。

### 10.3 飞书回复压缩例（推荐形态）

```
【管理】**结论…**
MODE=normal · O1=…（目的…）· O2=…
P2：主责我；步骤…；验收=…
→ 执行…
**证据** <url> · 4检全过
```

### 10.4 A 触发

Same failure class ≥2 in one session → change strategy or stop; if generalizable, patch `BEHAVIORAL_RULES.md` and/or this skill.

## 11. Source pointers (read only if need depth)

- Human wiki: https://futurus.feishu.cn/wiki/GbGKwFms6iRNYNkuHAhc1oASnKf
- Agent wiki: https://futurus.feishu.cn/wiki/BCrEwVWwji8gPLkWWktce9uknkd
- Human local: `workspace/leader/exports/AI_COLLAB_METHOD_V1.md`
- Method home: wiki `KAcdwk1jLiBW24kHVWhc169ZnOe`
- BRO intro: wiki `Z37owerstilt7GkQoRRcdqsDnwg`
- BSO mid: wiki `KG1uwwEbiiam7lknHK4cKZHgn2d`
