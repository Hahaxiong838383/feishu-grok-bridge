# dev198 Grok CLI 管理与回滚

准备基线为 dev198 代码 cccff46、CLI 1.0.92、控制面 v1.69.2。隔离环境内完成的测试不会更新生产版本号。Mini 未启用本服务。

## 已建立的站外备份

- dev198：/home/chuan/local/h-grok-preflight-20261123-111915-VS0E 。SHA256SUMS 覆盖实际 CLI、旧脚本、两个旧 unit 与 grok/agent 的软链文本。runner.before.tar 包含旧 Runner 和沙箱绑定代码，另附 runner.SHA256SUMS。
- aliyun-hk：/srv/h-control-backups/grok-cli-pre-release-20261123-0DEjPW 。before.tar 包含旧 server.mjs、lib/html.mjs 和发布证明；旧版本文件另存 version.before.mjs。分别执行 sha256sum -c SHA256SUMS 和 sha256sum -c version.SHA256SUMS。
- 这些目录为此次基线留证。若上线时指纹、版本或链指向不同，先按当时生产内容再备份。备份与恢复均不含租户工作区、凭据和会话。

## 发布顺序

1. 先收口提交并推送。控制面按发布 SOP 备份，候选在隔离 DATA_DIR 起服务测试；部署 server.mjs、lib/html.mjs、lib/version.mjs 和 lib/grok-cli-jobs.mjs，重新生成并核对发布证明。确认未登录访问 /admin/api/grok-cli 返回 401。
2. dev198 走 ops/deploy-sites.sh dev198，在静默窗口让 Bridge 与 Runner 都采用新代码。确认两个进程加载的新 commit、18 个 App 及当次租约与健康。运维 SSH 用已核验身份的路径。
3. 在 dev198 仓库根运行以下命令。若当前旧 updater 正在执行，等其正常退出。先停旧 timer 排除双更新器竞态。

       systemctl --user stop grok-auto-update.timer
       systemctl --user show grok-auto-update.service -p ActiveState
       # 仅在服务 inactive 时继续
       install -m 0644 deploy/systemd/{grok-auto-update.service,h-grok-cli-poll.service,h-grok-cli-poll.timer} ~/.config/systemd/user/
       systemctl --user daemon-reload
       systemctl --user enable --now h-grok-cli-poll.timer grok-auto-update.timer

4. 在系统架构页展开「执行站点 · Grok CLI 更新」。确认宿主和沙箱实测版本一致，再点检查更新。poll 与夜间 timer 共享 flock、版本目录、回执。夜间保留原自动更新策略；手动回滚之后固定该版本，显式安装（含确认相同版本）恢复夜间自动升级。安装和回滚任务等待空闲，排队超过 30 分钟失败，可重新提交。站点离线拒绝新操作。
5. 租户验收使用绑定的测试 Bot。记录新任务的沙箱二进制、真实回复、飞书 messageId 与在途任务终态，再对照页面和本机记录。不要重放历史租户任务。

## 回滚

发布前实测记录（2026-11-23）：在 dev198 独立 HOME 下，以官方二进制从 1.0.89 安装 1.0.92。占用时保留原入口；模拟空闲后新沙箱实测 1.0.92，早已启动的 bwrap 进程仍能执行原挂载的 1.0.89。回滚实测恢复 1.0.89。过时版本请求被拒；注入切换后校验失败，入口自动恢复并由新的沙箱回读。激活记录留在 dev198 的 /home/chuan/local/h-grok-rc-test.S1SJmD/home/.local/share/h-grok-cli/。该演练仅使用独立二进制入口和模拟任务信箱，未冒用线上租户。控制面 HTTP 和浏览器另用隔离实例验证。正式飞书回包与线上管理台点击留待发布窗口。

**仅回退 CLI**：点击「回滚上一版」。工作器会重新验证留存二进制，在空闲时原子换链，并重新从宿主与 bwrap 执行版本探针。激活失败且链仍属于本操作时自动恢复；站点端的 ~/.local/share/h-grok-cli/activation-*.json 记录每次操作的原版、候选路径和 SHA256。

**回退本次功能**：先停两个 timer，等待两个 oneshot 正常退出，核对现场指纹和最新激活记录。先恢复 CLI（如需），再退运行代码。若从站外备份手工恢复 CLI，校验 grok.before 的 SHA；把该二进制复制到持久、独立的版本路径，先测版本，再在同目录创建临时软链并用 mv -Tf 原子替换 grok 入口。按 agent.link 恢复配套入口并测两者版本，不指向已经清理的 downloads 文件。出现第三方改动时停止覆盖。

恢复备份中的 grok-auto-update.service/timer 及原脚本，disable 新 poll timer，移走本次安装的 poll unit，daemon-reload 并按原状态启用夜间 timer。用正常发布流程退 Runner 与控制面代码和版本证明；恢复控制面旧文件时仅移走本次新增的 lib/grok-cli-jobs.mjs，保留审计、租户数据、站外备份及任务记录。最后核对新鲜上报、租约、CLI、测试 Bot 的回复和送达。
