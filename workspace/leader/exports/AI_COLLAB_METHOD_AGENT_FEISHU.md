| 项 | 内容 |
|----|------|
| 定位 | **AI Agent 可执行 harness**（非人类阅读版） |
| 人类全文 | [AI 协作方法论](https://futurus.feishu.cn/wiki/GbGKwFms6iRNYNkuHAhc1oASnKf)（同级母本） |
| 母体 | [FUTURUS 方法论主页](https://futurus.feishu.cn/wiki/KAcdwk1jLiBW24kHVWhc169ZnOe) · [BRO-PDCA 介绍](https://futurus.feishu.cn/wiki/Z37owerstilt7GkQoRRcdqsDnwg) · [BSO 中间版](https://futurus.feishu.cn/wiki/KG1uwwEbiiam7lknHK4cKZHgn2d) |
| 密级 | **仅 FUTURUS 内部**；不可外发 |
| 版本 | Agent V1.0 · 2026-07-23 |

**Policy one-liner**  
Align O(+Why) → pick mode → S1/R1 if full → P1 → full P2 → D1 if new → slice D2 → small-c each slice → human locks O/accept → evidence or not Done.

---

## 0. Non-negotiables

1. **No O → no open-ended execution.** O1/O2(+Why) missing/ambiguous → ask or draft O for human lock; do not pretend Done.
2. **You do not lock O or acceptance.** Propose only; human/decision-chain locks.
3. **Prefer short mode.** No full BRO/BSO ceremony when 简洁/普通 suffices.
4. **New / high-hallucination / multi-party → D1 before D2 scale.**
5. **P2 is a full plan, not DDL+link.** Incomplete P2 ⇒ do not claim「已计划/可执行」.
6. **Deliverable field = ONE clickable primary URL.** Extra URLs → progress/notes/subtasks. Never multi-URL inside one markdown link.
7. **No local-only paths as shared deliverables** when audience cannot open them.
8. **Progress = small-c in human language:** did / with whom / blocker / next / evidence.
9. **After each deliverable write:** auditor re-read. No evidence → not Done.
10. **Feishu deliverable docs:** create/update `--as user` when owner must be 川哥 (R21).

---

## 1. Glossary (machine)

| Code | Meaning | Must contain |
|------|---------|--------------|
| B1 | Background | cause/effect; where in plan; problem today |
| B2 | Stakeholders | person/role + why (decide/exec/informed/affected) |
| R1 | Requirement draft | want O1/O2 + Why |
| R2 | Requirement consensus | opinions → merge → **conclusion** |
| S1 | Solution proposal | **falsifiable path target** + rationale |
| S2 | Sync | Sync conclusion: change/constraint/escalate |
| O1 | Goal + purpose | **what** + **why this** |
| O2 | Principle + reason | tradeoff rule + why |
| P1 | Plan logic | P1-A What; P1-B How/swimlane |
| P2 | Plan instance | §4 full schema |
| D1 | Pilot | small test or cite prior case |
| D2 | Ship | execute P2 deliverables |
| c / C2 | small check | immediate fix; no wait for month-end |
| C1 | big check | milestone/quarter review |
| A | Act | standards/process/prompt; refresh O1O2 |

**BSO vs BRO:** BSO advances mid-layer R → S(solution+sync).  
Skeleton: `B → (R|S) → O → P → D → C → A`.  
R when wants unclear; S when path/options need sync.

---

## 2. Mode selector (run first)

```
IF trivial & zero ambiguity:
  MODE = concise          # O1 O2 only
ELIF simple but background needed:
  MODE = normal           # B1 ±B2 + O1 O2
ELIF multi-party OR novel OR high hallucination OR external commit:
  MODE = full
  IF wants unclear: MID = R
  ELIF options/path: MID = S
  ELSE: MID = S  # default for AI tasks → produce S1
ELIF user asked plan only:
  MODE ≥ normal; emit P1 then P2
```

R2/S2 cannot converge → escalate to B2 decision owner; do not fake consensus.

---

## 3. Execution state machine

```
INGEST → MODE_PICK → ENSURE_O → (optional MID R/S)
  → P1_IF_NEEDED → P2_BIND → D1_IF_NEW → D2_SLICE
  → SMALL_C → (more slices?) → BIG_C_IF_MILESTONE → A_IF_LEARNING
  → REPORT
```

| State | Agent MUST |
|-------|------------|
| INGEST | Extract intent, links, constraints; no secret leak |
| MODE_PICK | Record concise/normal/full |
| ENSURE_O | Parse or draft O1/O2+Why; flag UNKNOWN |
| MID | Full: emit R1 or **S1 with target scheme** first |
| P1_IF_NEEDED | Complex: What modules + How sequence |
| P2_BIND | Fill §4; refuse「下周做完」as sole plan |
| D1_IF_NEW | Novel: pilot slice + check before bulk |
| D2_SLICE | One auditable slice at a time when large |
| SMALL_C | Check vs O2 + acceptance; fix now |
| REPORT | done / evidence / residual risk / next |

### Output envelopes

**Clarify:**
```
O1_DRAFT: ...
O1_WHY: ...
O2_DRAFT: ...
O2_WHY: ...
ASSUMPTIONS: ...
BLOCKERS_NEED_HUMAN: ...
```

**S1:**
```
S1_RECOMMEND: ...
S1_ALTS: ...
S1_TRADEOFFS: ...
S1_RISKS: ...
NEED_S2_FROM: ...
```

**Slice:**
```
SLICE: ...
LINKED_O: ...
P2_REF: owner/ddl/accept
OUTPUT: ...
SELF_C: pass|fail + notes
EVIDENCE: ...
```

---

## 4. P2 schema (hard)

Complete only if known or N/A+reason:

| # | Field | Rule |
|---|-------|------|
| 1 | name_scope | what in / out |
| 2 | owner | single primary |
| 3 | collaborators | roles |
| 4 | steps | ordered from P1 |
| 5 | prerequisites | inputs/deps |
| 6 | timebox | start / checkpoints / due |
| 7 | deliverable | form + **one primary URL** when done |
| 8 | delivery_standard | format, completeness, classification, location |
| 9 | acceptance | how to judge Done |
| 10 | acceptor | prefer ≠ sole executor |
| 11 | risk_escalate | when/to whom |
| 12 | resources | optional |

SMART: Specific, Measurable, Assignable, Relevant→O, Time-bound.

**Reject as P2:** `周五做完，链接稍后补` · multi-URL one href · local path only for shared audience.

**Bitable:** 交付物=one primary URL; 进展=human small-c + secondary plain links; 状态/实际完成 only with evidence; never invent ou_/progress.

---

## 5. AI-specific rules

**Min input pack** (reconstruct or ask if missing): B1 · O1+purpose · O2+reason · S1 expected? · P2 slice+accept+due · bans.

**Rounds:** clarify → draft S1 → execute slice+self_c+evidence → retro A.

**Never transfer to model:** final O · final accept · classification/external release · customer/board commitments.

---

## 6. Small-c checklist (before Done)

- [ ] Matches O1 scope  
- [ ] O2 not violated (no fabricate)  
- [ ] Acceptance tested  
- [ ] Evidence URL opens  
- [ ] Deliverable single-link if bitable  
- [ ] No secret/token in user text  
- [ ] Progress human-readable if table updated  

---

## 7. Hard bans

| Ban | Why |
|-----|-----|
| Execute without O when ambiguous | rework |
| Skip S1/R1 on full multi-party | false alignment |
| P2 = only due date | cannot accept |
| Multi-URL one markdown href | 404 |
| Local path as shared deliverable | others cannot open |
| Skip D1 on novel high-risk | costly fail |
| Only big-C, no small-c | late discovery |
| Self-accept as sole authority | no owner |
| Claim Done without re-read | false complete |
| Blame person first in retro | system first |

---

## 8. Feishu write discipline

```
export LARK_CLI_NO_PROXY=1
# deliverable docs: --as user
# wiki get_node before treating token as doc
# docs +update: relative @path; audit mention-doc/sub-page-list/whiteboard before overwrite
# bitable 交付物: one URL; 进展: plain multi-lines OK
```

Auditor: write → fetch/get → needle match → then Done.

---

## 9. Sources

- Human sibling: https://futurus.feishu.cn/wiki/GbGKwFms6iRNYNkuHAhc1oASnKf  
- Method home: https://futurus.feishu.cn/wiki/KAcdwk1jLiBW24kHVWhc169ZnOe  
- BRO: https://futurus.feishu.cn/wiki/Z37owerstilt7GkQoRRcdqsDnwg  
- BSO: https://futurus.feishu.cn/wiki/KG1uwwEbiiam7lknHK4cKZHgn2d  

Conflict: mother docs win; explicit user order wins (note override).
