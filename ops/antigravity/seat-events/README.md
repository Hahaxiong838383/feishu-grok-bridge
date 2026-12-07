# Rayman 席位的原生连接验证

Codeg 0.51.1 的设置页会等待同源 `/ws/events` 上的 `codeg-events` 子协议。单靠 `POST /api/health` 成功，页面仍会弹出「Connection lost」。专属网关先走已有 OIDC 席位检查，再通过仅网关用户可连接的 Unix socket 把请求交给本目录的服务。服务在 Rayman 的网络命名空间内向原生 Codeg 建立独立连接，固定连接回环地址和端口，由 Codeg 验证原生断言。

浏览器只接收 Codeg 实际发出的第一条完整文本 `{"channel":"__ready__","payload":null}`。缺失这条消息会关闭连接。此后两端的应用数据均在服务内丢弃，任一端断开后关闭另一端。连接时间上限为断言到期时间与 120 秒两者的较早者。浏览器自动重连时重新走 OIDC。成功转发时服务日志只写固定文本 `native_ready_forwarded`，用来确认生产网关实际转发过就绪消息。

## 发布与回滚

1. 从 PR #2 已部署配置的副本应用 `nginx.patch`。旧 SHA-256 为 `f6481760e994aab03be6237e2f26d0b39f5f427e9e9077b99651a977c3156db0`，候选为 `b0f8b30d0b7cbf2f8c17ce35b86740ea26dce81ea26c3f474f81c6d5523e2ef0`。依赖采用 PyPI 的 `websockets-15.0.1-py3-none-any.whl`，摘要在 `requirements.txt`。该 wheel 随服务私有安装。
2. 使用真实 Codeg 原版二进制及网页、独立 HOME、网络命名空间和测试签发方在浏览器复现旧弹窗，再验证候选页面收到原生就绪消息。运行 `python3 test_seat_events.py`，覆盖双向消息隔离、原生中断、非就绪消息、连接到期、来源与断言约束。
3. 安装器 `release.py` 在 dev198 持席位发布锁，核实基线后保存网关原字节及恢复程序到 `/var/backups/h-agy-seat01-events-b0f8b30d/`。启用五分钟回滚定时器，再安装两个 systemd 单元、服务脚本和私有 wheel。重启席位网关后回读进程的网络命名空间、Unix socket 权限、四个单元的运行状态及文件摘要。
4. 公网重验 TLS 指纹、验证入口和登录保护。事件连接对匿名请求返回 401，错误来源和子协议返回 403，带查询参数返回 404，Google 登录三条操作返回 403。通过后用安装器 `commit` 撤定时器，记录来源合并提交和各文件实机摘要。
5. 生产撤回命令为 `sudo /usr/bin/python3 -IB /var/backups/h-agy-seat01-events-b0f8b30d/release.py rollback`。先恢复 PR #2 网关并重启，再停用事件连接单元并删除本次安装的文件。核对原网关 SHA-256、原生服务状态及匿名事件请求恢复为 403。
