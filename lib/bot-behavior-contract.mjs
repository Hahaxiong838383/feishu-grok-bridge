// 2026-08-02.1：记忆检索的工具选择——grok 两套记忆工具并存（原生 memory_search
// 只搜会话残档 / ai-memory memory_query 才有长期记忆），托管块补读指引 +
// memory-recall task hint。真机翻车：问「时间偏好」走了 memory_search 答无记录。
// 2026-08-01.1：检索作用域改 scopes 双对象（main + _global）。
// 2026-08-02.2：检索教法从 scopes 嵌套数组改「分两次查」——真机取证 grok 写不对
// 嵌套形状（-32602 秒拒×2 后静默退回 main-only，availability last_accessed_at 未动）。
// 2026-08-02.3：D1 反向导出腿（_global→原生 global MEMORY.md）+ P25 偏好归记忆
// + memory_search 连字符教法 + 两出处仲裁教法。
// 2026-08-02.4：教法互斥修复——旧句「做事偏好唯一真源=SOUL」压过 P25，真机实锤
// bot 首句「听 SOUL.md 的」。归属统一：SOUL=人格/语气/协作风格，记忆=常驻偏好，
// 不一致摆两出处（profile-topology 索引块与 runtime context、IDENT_BLOCK、soul desc 四处对齐）。
// 2026-08-02.5：D3 双真源仲裁——SOUL vs 常驻记忆冲突检测挂 pushMirror（指纹门控
// +样板剥离+LLM 边界校验），用户后台「记忆校准」卡判决，赢家写进输家载体、
// 输家原文留档；判决乐观锁（源文本手改即作废重扫）。三引擎共享，无用户分支。
// 2026-08-03.1：新会话按钮与纯文本 `/new` 统一走真实 Runner；只有对应 CLI
// child 启动并成功退出后才回成功卡，失败恢复旧映射，禁止只弹飞书 toast 假报成功。
// 2026-08-03.2：新会话全程单卡状态机——点击瞬间发「⏳ 创建中」状态卡，CLI child
// 真实启动时原地更新「🚀 已启动」，成功后同卡更新为 ✅ 终态（真实验证语义不变，
// 只是把 10-20s 黑盒拆成可见阶段）；失败时状态卡收敛为 ⚠️ 并另发新消息强提醒。
// 2026-08-03.3：交付声明门禁（P0）——回复含「已完成/已写入」类交付声明而本轮
// 飞书审计零调用时，不再静默，披露「本次未调用任何飞书命令」当反证；审计被
// 截断（tampered）无条件披露。只摆事实不下结论，误报代价=多一行真话。
// 2026-08-03.4（P1）：①Stop 验证门 hook 下发全租户——写后未回读 / 零调用交付
// 声明在 CLI 收尾前被 block，理由喂回模型自纠（每 turn 至多拦一次，fail-open）；
// ②proactive/后台链路补齐 larkAudit 事实行（旁路盲区闭合）。
// 2026-08-03.5（P2）：①身份硬约束——租户 lark-cli 钉 strict-mode=user（每任务
// 自愈漂移），wrapper 拦 `--as bot` 与策略修改、`--as` 值入审计（此前值不入日志，
// "0 条 --as bot"根本数不出来）；②读全量护栏（H-0070）——wrapper 捕获列表读的
// has_more/count 补 meta 审计行，has_more=true 当场 stderr 提示 + 事实行披露 +
// Stop hook 拦「未读全就收工」；③权限对账卡带「重新授权」按钮，分批（200/批，
// 飞书设备流实测 250 过 350 拒）链式补齐待重新授权 scope，完成后回发刷新对账卡。
// 2026-08-03.6（P2b 事件驱动化）：①窄流授权完成后跟发「一次补齐」对账卡——
// 撞墙路径只补当次 scope，存量租户 token 缺口 260~350 项会滴灌式反复撞墙；
// 窄流 onComplete(ok) 时 bust 缓存复扫，待重新授权 ≥ H_REAUTH_FOLLOWUP_MIN
// （默认 20）就跟发完整对账卡（按钮点击现开流，不过期），per-uid 24h 去重、
// 入口预占防并发双发、失败回滚不烧窗口；②「应用未配置」owner 摘要告警——
// 租户撞到后台未开通权限时 owner Bot 给管理员推摘要卡（谁/appId/缺口域/权限页），
// 同应用 24h 去重，名单从「管理员定期扫表」改为事件送达；管理员退出发送环。
// 2026-08-03.7（P0a+P0b 执行保真层）：①Stop hook 判定④——回复声称写入/修改
// 而本轮审计只有读命令零写命令 → block（判定②只拦零调用，「2 次读+声称批量
// 更新 8 条」从真空格穿过，真机实锤）；CLAIM 正则补(?:批量|全部)?前缀；
// ②wrapper 业务域命令补记 rc= 行，事实行披露「其中 M 次失败」——okr 全 rc=3
// 仍被编成查询成功，无 rc 的事实行反给编造背书；③grok 模型钉死+池校验——
// scaffold 曾钉死已下架的 grok-code-fast-1，CLI 静默 fallback 到
// grok-4.20-non-reasoning（非推理档），全租户智力降级零观测（owner 走订阅通道
// grok-4.5）；ensureGrokModelPin 每任务自愈，desired 不在池回退默认、默认也不
// 在池保持现状告警，trace task_begin 记实际钉定模型；④用户平台模型自选——
// 控制面 /api/model + dashboard 选择器，列表来自 Bot 上报的 models_cache
//（CLI 每任务自刷新，新模型上线自动可选），经 /internal/users 同步链下发。
// 2026-08-03.10：①人格/规则编辑框只暴露用户正文，h-profile-index 等平台托管块
// 继续留在真实文件但改为只读说明，避免保存后重建索引造成“内容被恢复”的错觉；
// ②纯 compute orphan 没有 replay/RPC 胶囊时用 coordinator identity 写原任务终态，
// 防止管理员取消后下一轮恢复扫描再次出现。两项都走共享层，不允许 uid 特判。
// 2026-08-03.11：①Base Intake 在成功卡送达前校验验收码、可信运行状态、敏感
// 信息和 lark-cli 审计，不合格只发失败卡；②上下文报告展示租户内真实引擎入口、
// 执行站点和隔离模式，不再泄露或误用执行站管理员 HOME 路径。
// 2026-08-04.1：H-0050 自进化全租户化。租户复用 owner 的建议/详情/接受/应用/
// 忽略按钮协议，但评分只读本人无正文摩擦，状态和提案按 userRoot 隔离；应用只改
// 本人行为规则，应用前快照、写后回读、失败回滚，owner 原角色进化链保持不变。
// 2026-08-04.2：①`workspace/BEHAVIORAL_RULES.md` 进配置快照白名单——此前 H-0050
// 应用会对用户宣称「快照版本 N」，而那个快照里根本没有被改的规则文件，回滚是空的；
// ②建议卡与提案卡必须标注证据强度（零摩擦样本时明说这是通用建议），提案带
// `evidence.weak` 并改用橙色卡；③新一轮评估覆盖 pending 时把旧提案标 `superseded`
// 并在新卡上告知，不再让用户那次「接受」静默作废。
// 2026-08-05.2：一次性提醒支持控制面显式授权的跨用户收件人。调度仍由创建者的
// Bot 送达，目标使用授权用户的 union_id；未授权对象在创建时拒绝，飞书 230013
//（Bot 对收件人不可用）按永久失败处理并提示发布应用/扩大可用范围。支持按租户 UID
// 灰度，未进名单的 Bot 不注入提醒网关也不触发一次性任务。
// 2026-08-05.3：H-0076 对话式 Skill 发现与演进。租户 Bot 分析近 7 天成功任务，
// 3 次相似任务才主动提示，同一模式 7 天冷却；用户主动 `/skill` 可随时分析。
// 创建/更新仅限本人 L2，未确认零写入；共享 Skill 只直接使用或复制到 L2 后更新。
// 写入统一走控制面安全扫描与 expectedSha 门，旧版自动留存，安装 SHA 回读一致才宣称生效。
// 2026-08-06.1：任务成功/失败终态卡新增“吐槽”飞书表单直达入口；URL 不可信或
// 未配置时隐藏，绝不退回会触发引擎的 callback。新功能公告改为部署验收后事件驱动，
// 控制面按 Person 去重和站点筛选，执行面经 Delivery Outbox + 稳定 UUID 可靠送达，
// 内容为人工确认的结构化短卡，不运行模型、不进入会话历史。
// 2026-08-09.1：H-0065 记忆自动分类。后台新建记忆默认「AI 自动」档（不带分类
// 字段提交），执行面在用户实例上调分类 LLM 打 lifecycle/认知类型/类别，来源三态
// source=auto/manual/default 落 lifecycle store：显式选择=manual 且自动路径永不
// 覆盖；分类器不可用或低置信落保守默认 long（错标 short 会被到期清理真删，宁长
// 勿短），llm-unavailable 与低置信在日志分开记。镜像补标链给存量无分类页每轮限量
// 补自动标签（每页 3 次尝试上限），用户后台展示「AI 分类/手动分类」来源徽章与
// 置信度。H_MEMORY_AUTO_CLASSIFY=0 熔断补标链。
// 2026-08-11.4：话术活人感（南鸽反馈：回复太像机器/模板）。①缺省 SOUL 第四代：
// 「说话风格」节改为「像同事说话」正面示范+客服模板句禁令；未改模板的存量用户
// 整文件迁移，已自定义 SOUL 的用户按**节级增量**迁移——只有「说话风格」节仍是
// 旧模板原文才原位换新，用户改过/删过该节一个字不碰。②三引擎平台语气底线：grok
// core 铁律第 13 条、omp systemAppend 说话风格段、h-method 块（omp-harness +
// grok memory-routing 两投放面）各加同款「像同事不像系统播报」条，均声明用户
// SOUL 优先。③高频固定卡片去模板腔：入队/心跳/开工/完成封条四处，任务预览提前、
// cwd/session 等技术元数据降为尾注。
// 2026-08-12.1：H-0094 定时任务全租户可用。①总闸 H_ONCE_REMINDERS 打开（此前
// =0，CLI 不装/网关不起/env 不注入，bot 只能用引擎自带 scheduled task——进程
// 退出即灭，「定时任务又丢了」死循环）。②daily 任务补 bot 侧创建面：契约
// normalizeDailyScheduleInput（recipient 仅本人）、schedule-action create 支持
// kind=daily（saveSchedule upsert-by-name，同名覆盖不占新名额）、cancel 放开
// daily、CLI --daily-at HH:MM。③方法块两投放面加「定时需求走 h-reminder skill
// + $H_SCHEDULE_CLI，禁引擎自带 task」主动教学；控制面发布 h-reminder L0 skill
//（此前 self-background-guard 纠偏指向的 skill 根本不存在）。
// 2026-08-12.2：定时任务防重放冻结。daily 的 RPC requestUuid 由 taskId slice(0,50)
// 得来，前缀 sched-<uid>-<defHash> 恰好 ≥50 → 时间戳被切 → 跨天同键 → runner-rpc
// 容灾层把首日结果当缓存重放：每条 daily 只有第一天真跑，之后每天送旧内容
//（真机：杨平晨报 8-07 首跑后连播 6 天，送达/健康态全绿）。超限键统一走
// boundedRequestId（前缀+全串哈希，同串同键异串异键）；验收探针同型截断一并修。
// once 提醒（sched-once-<id36> ≤47）与 base_intake（快照哈希 40，幂等是有意设计）不受影响。
// 2026-08-12.3：出站消息幂等键同型截断加固（.2 同族收尾）。feishu-send requestUuid
// 超长 base slice(0,40)、卡片降级路径预 slice(0,32) 与 daily 冻结同根因——「尾部才
// 有差异」的长 base 共 uuid，飞书幂等去重静默吞第二条。当前生产 base（outbox 兜底
// 40 位哈希 / boundedRequestId ≤50）未踩中，属防御性统一：超限改 boundedRequestId
// 同型「前缀+全串 sha256 前 40 位」，分块/形态 suffix（t·c·action·f0）原样保留在
// 尾部，50 上限不变。用户无感知，不出上线公告。
// 2026-08-12.4：失败卡文案按引擎与线路分流（截断族第三例收尾）。三个 runner 都用
// `stderr.slice(-N)` 只留尾巴，grok 的长 JSON 报错把 message 头部的 already in use /
// Unauthorized (401) / spending-limit 挤出窗口 → isSessionConflictError 与
// presentTaskFailure 双双恒 false：会话冲突自愈整段窗口零触发（session mint 计数=0），
// 用户连收 6 张「会话仍在收尾」误导卡（真机：杨平 403 额度耗尽、Kathy 自定义接口 401）。
// 统一走 boundedErrorText 保头限长（700，能整段穿过下游 rpc 800 保头那跳），且脱敏提到
// 截断之前（先截后脱会留下没有 Bearer 前缀的半截 token）。分类层同步：401 按引擎前缀
// 出文案（grok 线路不再冒充 Kimi 让人去重绑 Kimi Code），新增 provider_quota 分类给
// 额度耗尽专属提示。用户可见文案变更。
// 2026-08-13.1：模型 id 非法时追探账号活性。这是截断族之外的**新族**——证据不是被
// 截掉了，而是**从来就没进过错误文本**：grok CLI 校验 `-m` 在参数阶段，模型不在池里
// 直接 exit 1，业务请求根本没发出去，错误里只有 `unknown model id`，没有任何 403 /
// 额度线索。而「池里没有这个模型」最常见的原因恰恰不是模型不存在，是**账号被停**：
// 额度耗尽 → /v1/models 返回 403 → CLI 拉不到远端池 → 退回内置池（只有 grok-4.5）
// → 钉定的 grok-4.6 被判非法。真机（张雨琦，2026-08-13 09:06 起连续失败）用户收到的
// 是「模型不存在」，真相是「你该充值了」，方向完全指反，且他自己永远查不出来。
// 现在 runner 在这条分支上主动打一次 /v1/models，把上游原话的 httpCode + error code
// 追加到错误尾部，交给既有 provider_quota / provider_auth 分类命中；探针无结论则原样
// 保留，绝不替上游编造定性（否则真正的模型配置错误会被误报成额度问题）。用户可见文案变更。
// 2026-08-13.2：重试链上**派生错误不许盖掉根因**。同批 .1 修好了「模型 id 非法 →
// 追探账号 → 额度卡」，但那条只在 new-session 路径生效；定时任务与连续对话走的是
// **resume 路径**，那里 `unknown model id` 既不是 auth 失败也不是会话冲突，落进
// 「other resume miss」分支——它用**同一个 sessionId** 再试一次，必然撞
// `Session ID ... is already in use`，然后把这个派生错误抛出去，第一次的根因（连同
// 刚补进去的账号探针结论）被整个丢弃。真机代价：张雨琦 09:06 晨报，真因是额度耗尽，
// 用户收到的是「会话仍在收尾」。既指错方向，也让这类故障在日志里全聚成 session_conflict
// 一类，按真实原因统计和优化无从谈起。现在两个错误都进日志，只把根因抛给用户。
// ⚠️ 判据只在「第二次是占用类且第一次不是」时翻转——第一次本身就是冲突时，第二次才是
// 新信息，照常抛第二次（否则会盖掉 mint 新会话后暴露的真错误）。用户可见文案变更。
// 2026-09-06.1：平台预置行为规则 P 段增量下发——P26「先做后说：完成时态必须对应本轮
// 真实调用，不许用将来时收尾」+ P27「只有四种情况停下问人，其余自己定并列假设」
//（抄自 grok 自带 implement skill 的反幻觉纪律与 superpowers 的四停机条件，对症
// 「说了要输出正文却是空的」「已批量更新 8 条实际只读 2 次」与飞书异步通道的过问/漏问）。
// 机制：新增 migrateBehavioralRulesPSection——用户文件含「## 平台预置规则」且最大 P 编号
// 小于平台新编号时，把缺的 P 条追加到 P 段末尾（R 段之前），R 段一字不碰、用户删过的 P
// 不补回。此前整文件迁移只认「一字未改」，而真机盘点 18/18 租户都已有 R 规则——P 段升级
// 从 08-02 起没到过任何人手里。每任务 ensureProfileScaffold 自愈，无 uid 分支。用户可见
// 文案变更（规则文件多两条）。
// 2026-12-19.1：Grok Build 私聊模式、工具进度分片、模型恢复和文档回读。
export const BOT_BEHAVIOR_CONTRACT_VERSION = '2026-12-19.1'

export const SHARED_BOT_MECHANISMS = Object.freeze([
  'task_mode',
  'inbound_debounce',
  'session_queue',
  'weighted_fair_capacity',
  'orphan_operator_recovery',
  'sqlite_maintenance_visibility',
  'isolated_runner_worker',
  'self_background_guard',
  'direct_message_background_yield',
  'new_task_forced_background_yield',
  'final_delivery',
  'permission_recovery',
  'lark_cli_bootstrap',
  'current_bot_direct_authorization',
  'permission_specific_authorization',
  'task_session_log',
  'authoritative_task_history',
  'memory_capture',
  'profile_topology',
  'profile_editable_boundary',
  'error_redaction',
  'global_fix_propagation',
  'proactive_acceptance_delivery',
  'runner_timeout_envelope',
  'delivery_attempt_deduplication',
  'single_terminal_event_after_delivery_ack',
  'runner_rpc_replay_capsule',
  'parallel_orphan_rerun',
  'orphan_terminal_reconciliation',
  'unified_proactive_task_pipeline',
  'base_intake_worker',
  'base_intake_validation_gate',
  'context_runtime_truth',
  'memory_lifecycle',
  'evolve_card_actions',
  'memory_conflict_arbitration',
  'verified_new_session_command',
  'new_session_live_status_card',
  'delivery_claim_zero_call_disclosure',
  'stop_hook_write_verification',
  'proactive_lark_audit',
  'user_identity_strict_mode',
  'read_coverage_guardrail',
  'read_scope_disclosure',
  'model_query_gateway_answer',
  'scope_reauth_self_serve',
  'reauth_followup_after_narrow_grant',
  'console_gap_owner_alert',
  'write_claim_zero_write_gate',
  'call_failure_disclosure',
  'grok_model_pinning',
  'model_self_service',
  'persistent_authorized_reminder_gateway',
  'reminder_platform_receipt_gate',
  'conversational_skill_proposal',
  'confirmed_personal_skill_mutation',
  'skill_install_readback',
  'feedback_form_entry',
  'release_announcement_delivery',
  'release_announcement_deduplication',
  'memory_auto_classification',
])

export const SHARED_FIX_POLICY = Object.freeze({
  scope: 'all_registered_bots',
  implementationBoundary: 'bridge_or_shared_lib',
  acceptanceDelivery: 'every_registered_bot_proactively_messages_bound_user',
  userRetestRequest: 'forbidden',
  forbiddenSelectors: Object.freeze([
    'uid',
    'appId',
    'user_name',
    'bot_name',
    'test_account',
  ]),
  requiredReleaseChecks: Object.freeze([
    'contract_version_bump',
    'full_test_suite',
    'all_app_unique_version',
    'cross_engine_real_runner_probe',
    'every_bot_proactive_delivery',
  ]),
})

export const ENGINE_ADAPTER_BOUNDARIES = Object.freeze({
  grok: Object.freeze([
    'sticky_session',
    'session_conflict_recovery',
  ]),
  kimi: Object.freeze([
    'short_token_refresh',
    'timeout_continuation',
  ]),
  omp: Object.freeze([
    'provider_model_adapter',
  ]),
})

export function buildBotBehaviorContractSnapshot() {
  return {
    version: BOT_BEHAVIOR_CONTRACT_VERSION,
    sharedMechanismCount: SHARED_BOT_MECHANISMS.length,
    fixScope: SHARED_FIX_POLICY.scope,
  }
}
