# Antigravity 私聊文档任务和断流处理

在维护机的独立工作树 `h-incident-20261224.QjP6ruLm/fix` 由 codex 维护 `fix/h-agy-feishu-network-20261224`。从 main 单独发布，避免带入尚未发布的 Grok 改动。保留分支直至生产验证及合并完成。

* 私聊提到“这个文档”但未带链接时，等候同会话后续独立链接最多 3 秒。仍按原消息、发送人和私聊校验来源。小文档优先用一次 Markdown 读取保留表格，锚点只取指定块。
* 官方客户端可能以正常结束标志返回整条网络错误文本。识别后禁止记成功。仅在本片未见工具、审批、私聊 MCP 调用或新回执时允许一次原会话接续。接续仅传断点指令，不重复提交任务正文。断线、权限拒绝、待核对写入不走网络接续。
* 粘贴任务编号和运行时间后单纯询问进度，直接返回当前会话的后台任务面板。
* 核验命令为 `node --test test/antigravity-{slices,model-recovery,inbound,linked-office}.test.mjs test/command-probe.test.mjs`，53 项通过，退出码 0。发布前还须验证全量回归、隔离运行和线上在途状态。原消息正文和业务数据留在所属租户。
