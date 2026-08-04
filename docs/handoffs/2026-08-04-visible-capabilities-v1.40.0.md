# H 平台可见能力二阶段 v1.40.0 · cc 收口交接

- 时间：2026-08-04 08:41 CST
- 仓库：`/Users/rayman.chen/mycc/2-Projects/feishu-grok-bridge`
- 分支：`codex/h-mini-ab-poc`
- 基线：`6fb65da01b5809e41e9c0cbe0218a2c5ac56567d`
- 状态：本地实现和全量回归完成；**未提交、未推送、未部署**。Git 收口权归 cc。

## 1. 已完成

### 系统架构 Tab 二阶段

- 架构快照升级到 schema v5，增加真实路由、关键代码登记、漂移检查、历史 Diff 和主动告警。
- 历史按 revision 去重，状态文件 `0600`、原子写，告警有冷却与恢复语义。
- 管理台新增“漂移检查 / 主动告警 / 与上一版本对比 / 历史与登记范围”。
- 控制面待发布版本升到 `v1.40.0`。

### H-0069 新建记忆入口

- 用户后台“我的记忆”增加“＋ 新建记忆”。
- 标题、正文、生命周期、认知类型、内容类别、固定和到期时间均可设置。
- 客户端不能指定路径；服务端生成 `grok/manual/YYYY-MM-DD/<随机8位>.md`。
- 继续走现有控制面队列 → 当前租户执行机 → ai-memory → 镜像回读确认链。
- Grok 用户同步原生 `.grok/memory`；Kimi/OMP 不凭空创建 Grok 源树。

### H-0050 自进化全租户化

- owner 保留原有角色 Prompt 进化链；租户使用等价的建议、详情、接受、应用、忽略卡片协议。
- 租户评分只读本人无正文摩擦形状，不读取或保存对话正文。
- 状态和提案物理落在本人 `<userRoot>/.h-evolve/`，文件 `0600`。
- 提案只修改本人 `BEHAVIORAL_RULES.md`；应用前快照、写后回读、失败回滚、重复规则不叠加。
- 卡片仍校验绑定操作者、decisionId、过期和 inFlight；租户 role 强制收口为 `all`。
- 租户上下文缺失时 fail-closed，绝不回落到 owner 全局评分、状态或提案。
- 提案 decisionId 禁止路径字符，提案写入和应用使用 per-file mutation queue；提案记录 uid，跨租户应用拒绝。
- 行为契约升到 `2026-08-04.1`，新租户测试已纳入 `npm test`。

## 2. 本地验收

- H-0050 专项：28/28。
- 架构 Runtime：27/27。
- 架构、页面、记忆专项：77/77。
- 页面所有 `<script>` 块语法门：通过。
- 完整 `npm test`：exit 0。
- `node --check bridge.mjs`、`node --check lib/tenant-evolve.mjs`：通过。
- `git diff --check`：通过。
- 反向扫描未发现真实 token、用户/App 标识、网络节点参数或新增私人绝对路径；源码中的
  `SERVICE_TOKEN`、`refresh_token` 和历史 `/home/chuan` 仅为既有安全说明或防泄露断言。

cc 必须在提交现场重跑，不能把以上数字直接当最终发布证据。

## 3. 选择性提交清单

只暂存以下文件，禁止 `git add .`、`git add -A` 或清理工作区：

1. `bridge.mjs`
2. `control-plane/lib/architecture-registry.mjs`
3. `control-plane/lib/architecture-snapshot.mjs`
4. `control-plane/lib/architecture-drift.mjs`
5. `control-plane/lib/architecture-history-store.mjs`
6. `control-plane/lib/html.mjs`
7. `control-plane/lib/version.mjs`
8. `control-plane/server.mjs`
9. `control-plane/test/architecture-snapshot.test.mjs`
10. `control-plane/test/architecture-drift.test.mjs`
11. `control-plane/test/architecture-history-store.test.mjs`
12. `control-plane/test/memory-editor.test.mjs`
13. `control-plane/test/pages.test.mjs`
14. `lib/bot-behavior-contract.mjs`
15. `lib/evolve-card-action.mjs`
16. `lib/memory-mirror.mjs`
17. `lib/tenant-evolve.mjs`
18. `test/all-bot-mechanism-contract.test.mjs`
19. `test/evolve-card-action.test.mjs`
20. `test/memory-management.test.mjs`
21. `test/tenant-evolve.test.mjs`
22. `package.json`
23. `docs/pi-inspired-roadmap.md`
24. `docs/rollbacks/2026-08-04-system-architecture-phase2.md`
25. `docs/rollbacks/2026-08-04-visible-capabilities-phase2.md`
26. `docs/handoffs/2026-08-04-visible-capabilities-v1.40.0.md`

明确排除并保留现场：

- `deploy/dev198/ai-memory-llm-proxy/__pycache__/`
- `ops/__pycache__/`
- `output/`
- `workspace/.acceptance/`

## 4. 提交前复验

```bash
node --check bridge.mjs
node --check lib/tenant-evolve.mjs
node --test test/tenant-evolve.test.mjs test/evolve-card-action.test.mjs \
  test/all-bot-mechanism-contract.test.mjs test/evolve-card-acceptance.test.mjs \
  test/feishu-card-action.test.mjs
npm run test:runtime
node --test control-plane/test/memory-editor.test.mjs control-plane/test/pages.test.mjs \
  test/memory-management.test.mjs control-plane/test/architecture-snapshot.test.mjs \
  control-plane/test/architecture-drift.test.mjs \
  control-plane/test/architecture-history-store.test.mjs
npm test
git diff --check
```

然后逐行核对 `git diff --cached` 与上述 26 项一致，敏感模式反向扫描必须为零真实命中。

## 5. 部署顺序

1. 先分别建立 aliyun-hk、dev198、Mini 的站外/站点外回滚点并记录 SHA256。
2. 先部署控制面 v1.40.0，验证登录、系统架构 Tab、架构 API/SSE、用户后台新建入口。
3. 再部署 dev198 与 Mini 执行面；任何共享 lib 变化都执行 **Bridge + Runner Worker 双重启**。
4. 核对双站 health、唯一租约、所有 App connected、队列、Outbox 和
   `behaviorContractVersion=2026-08-04.1` 全部一致。
5. owner 不迁移、不改凭据、不复制工作区或记忆。

## 6. 线上验收

### 系统架构 Tab

- 人工制造可回滚的测试漂移，验证漂移项、主动告警、revision 历史和恢复事件。
- SSE 被动更新与可见/隐藏轮询兜底都要有真实请求证据。

### H-0069

- 用测试租户在用户后台新建唯一标题记忆；看到“排队 → 执行 → 镜像读回”完成态。
- 原 Bot 随后主动查询该记忆；Grok 用户同时核对 ai-memory 与原生源，Kimi/OMP 只核对 ai-memory。
- 不要求用户再发消息测试，验收任务由 Bot 主动完成并送达。

### H-0050

- 先由测试租户发“评估进化”，收到建议卡；点详情只能看到无正文统计。
- 点接受生成提案；点应用后只改本人行为规则，并看到快照版本与读回成功。
- 第二个租户不能操作第一个租户的 decisionId；owner 原角色进化链仍保持原行为。
- 自动验收只允许详情动作，禁止自动接受、应用或忽略生产提案。

## 7. 后续顺序

发布并完成以上可见能力验收后：

1. Mini B2 物理隔离与 dev198 A/B 对等验收；
2. Mandatory Action Gateway 真实工具链接线；
3. P3 租户 ai-memory hooks 仅评估：hooks 下发 → observations 修复 → 全租户真机验证 →
   `SCOPE_BLOCK` 退役。评估期间不改变生产默认路径。
