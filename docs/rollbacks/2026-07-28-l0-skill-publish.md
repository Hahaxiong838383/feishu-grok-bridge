# L0 Skill 发布链路回滚记录

## 变更范围

- 控制面新增 `POST /internal/skills-publish`
- `skills-store` 新增平台 Skill 原子更新能力
- L0/L1 新增共享隐私扫描
- 执行面同步前增加共享隐私复扫
- 新增 `scripts/publish-l0-skill.mjs`
- 新增通用版 `lark-schedule-collab`

## 回滚触发

- 控制面无法启动或 Skill 管理 API 回归
- 执行面同步器拒绝已有安全 Skill
- 用户后台 Skills 页面异常
- L0 Skill 在非目标租户不可见或发生隐私误放行

## 回滚步骤

1. 恢复控制面 `server.mjs`、`lib/skills-store.mjs`、`lib/skills-scan.mjs` 和 `lib/skills-publish.mjs` 到变更前版本。
2. 重启控制面并确认健康接口、管理员页面和用户页面可访问。
3. 恢复执行面 `lib/skills-sync.mjs`、`lib/skills-scan.mjs`，重启 bridge。
4. 如需撤回本次 Skill，在控制面管理台移除 `lark-schedule-collab`；等待同步器从共享目录和 manifest 删除。
5. 对比控制面 `skills.json` 备份、执行面 `.skills-manifest.json` 与共享目录，确认三者一致。

## 数据保护

- 发布前备份 `/srv/h-control/data/skills.json`。
- 不直接编辑生产 `skills.json`；新增、更新和撤回都走 store/API。
- owner 私有 Skill 原件保留，不纳入 Git，不覆盖现有运行态改动。
