# H 控制面 v1.58.1 发布溯源补签与回滚说明

## 当前状态

- 生产 H 控制面已运行 `v1.58.1`，核心运行文件与已推送 Source Commit `f05916f6c35619a907ad9ecc89f58cf5c3febafc` 哈希一致。
- Runtime Release Provenance 代码已经运行，但生产缺少 `runtime-release-provenance.json`，因此 `/healthz.release.state` 为 `unverified`。
- 本动作只补写 Manifest，不覆盖程序文件、不修改环境变量、不重启 `h-control`，也不触碰 Bridge、员工私人 Bot 或 QNAP。

## 执行门禁

1. `check` 必须确认运行源码提交和补签工具提交都已推送到 `origin/main`。
2. 必须从运行源码提交重新构建 Manifest，并逐文件对比生产 SHA-256；任何文件不一致立即失败。
3. 公网版本必须仍为 `v1.58.1`，服务必须 active，发布状态不得是 `drifted`。
4. `attest` 必须同时提供 `H_CONTROL_ATTEST_APPROVED=YES` 和本轮明确授权引用。

## 自动回滚

- 写入前备份旧 Manifest；若原文件不存在，则记录 `manifest-was-missing`。
- 使用同目录临时文件和原子 `mv` 安装 Manifest。
- 写入后等待运行时缓存刷新，验证 `/healthz.release.state=in_sync`、Source Commit 和不一致数。
- 同时对比 `MainPID`、`ActiveEnterTimestamp` 和 `NRestarts`，证明未发生重启。
- 任一检查失败，恢复旧 Manifest；原先不存在则删除新 Manifest。

## 后续正式发布

后续代码版本仍走 `ops/deploy-company-ontology-control-plane.sh`，必须从已推送 Source Commit 构建，暂存目录全量测试通过后创建备份，并在川哥单独授权后仅重启一次 `h-control`。
