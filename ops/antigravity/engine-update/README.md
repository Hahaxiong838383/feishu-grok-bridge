# dev198 单席 Antigravity 更新

H 平台「引擎」显示本机与官方版本。执行端定时查询 H 平台，官方清单缓存 240 秒。只有本人在网页确认已检测到的更高版本，执行端才会安装。没有新版本时「立即更新」保持禁用。飞书私聊可以切换执行模式。

## 安装和复核

1. 核对发布记录、当前 CLI 摘要、席位配置和旧版备份。在受信任的 root 目录中，从同一提交取出本目录的源文件和单元。以 root 执行 `python3 -IB provision.py`。程序遇到内容不同的已有安装会中止。
2. dev198 从系统配置确认 HTTPS 代理与 `dev198-proxy.conf` 一致后，把该文件装到 `/etc/systemd/system/h-agy-update.service.d/10-dev198-proxy.conf`。仅限这台主机的更新服务。不要把租户的环境文件传给 root。
3. 执行 `systemctl daemon-reload`，启用并启动 `h-agy-update-probe.socket`。候选二进制由更新器写入独立位置。在执行器和 CLI 已通过校验后，启用并启动 `h-agy-update.timer`。用 `systemctl start h-agy-update.service` 可触发一次检查，也会处理已确认的更新请求。
4. 检查定时器的实际触发时间及服务退出状态，再从 H 平台回读两项版本、上次检测时间和执行模式。获取清单失败时页面会显示错误，此时单凭服务退出码无法判断检测成功。

## 失败处理

下载来源和摘要、包结构、目标版本、候选 ACP 模式及模型均须通过校验。执行席位连续空闲 60 秒后才替换。新版 CLI 单独记录兼容性检查并引用此前 H 侧验收凭据。若切换后回读或正式套接字探测失败，恢复原 CLI、摘要清单和席位选择器。中断时下次启动优先检查 `/var/lib/h-agy-update/uncommitted` 并恢复。备份保留在同目录下的 `cli-*`。人工恢复前先停定时器，核实没有正在安装的任务，核对发布记录和实机摘要。遇到其他发布的版本或未知摘要应保留现场。

回归测试可在仓库根目录执行 `python3 -IB ops/antigravity/engine-update/test_update.py`。
