# H 平台飞书文档外分享

所有已启用本人飞书业务命令的 Antigravity 席位共用这条路径。只处理用户已指定的文件和操作。调用身份由 H 绑定，调用方不能传 `--as`、`--yes` 或原始 URL 替代文件 token。

## 按文件处理

1. 先把知识库节点解析成底层文件的 `obj_token` 和 `obj_type`。同一底层文件去重一次。用 `drive metas batch_query` 读取 `sec_label_name`，用 `drive +permission-get-setting` 读取 `permission_public.external_access_entity`。已是 `open` 的文件跳过开关写入。
2. 若用户已明确同意把指定文件调整为“外部受控”，先用本人身份调用 `drive +secure-label-list`，按中文名称精确匹配当前租户的标签 ID。已是目标密级的文件跳过调整。对已确认的源密级使用 `drive +secure-label-update`，再查元数据核对目标。不能把源密级未知或另有保护要求的文件当作默认密级。飞书返回 `1063013` 时记录待审批和原文档链接，继续处理下一份，不重复提交。[飞书 CLI 密级接口说明](https://github.com/larksuite/cli/blob/main/skills/lark-drive/references/lark-drive-secure-label.md)
3. 在 `lark_business` 调用下列命令。第一次可以用 `preview` 代替 `run` 确认计划。

```json
{"mode":"run","command":["drive","permission.public","patch"],"options":{"token":"FILE_TOKEN","type":"sheet","data":{"external_access":true}}}
```

4. H 用本人身份发送经核对的 v1 PATCH，再调用 `drive +permission-get-setting` 读取 v2 设置。也接受 `data` 仅含 `external_access_entity: "open"`，会转成 v1 的布尔字段。只有回读为 `open` 才返回 `external_access_verified`。如遇 `91011`，记录标签拦截。按第 2 步处理并核实后可在同一任务内重试。请求超时、响应丢失或回读不明时先重新查询，不能盲目重复写入。
5. 对外分享、链接共享范围和外部协作者权限是不同设置。此命令只开启对外分享，不改链接共享，不添加协作者。按另行授权核对指定协作者的权限。验收表分列记录节点、底层类型、原密级、当前密级、开关回读、协作者权限和失败原因。

## 本次验证和回滚

- 在 dev198 用正式 CLI 对 `sheet`、`bitable`、`file` 分别预演。候选包通过本人租户沙箱访问新建空白表，验证默认密级下触发 91011、改为外部受控、核实密级、同任务重试、回读开启及重复调用去重。链接可见性保持原样，未添加协作者。验收后关闭外分享并清理测试表。未写入现有知识库。
- `node --test test/tenant-lark-*.test.mjs test/antigravity-*.test.mjs` 通过 81 项，`umask 022 && npm test` 返回 0。实机重新核对署名文件清单和进程，见[发布回执](2026-12-18-drive-sharing.json)。清单由对应源码标签的 `lib/deploy-meta.mjs` 遍历生成，以每个相对路径、换行、文件 SHA-256 十六进制、换行累积计算 SHA-256。
- 只更新 dev198 执行器。回滚先确认当前进程和清单仍为本次发布，核对备份脚本摘要。在途清零并连续静默 60 秒后，在备份目录执行 `/usr/bin/python3 -IB release.py operator-restore`，回读前版进程、执行凭据、Bot 集合、队列和模式。代码回滚不会反向修改文档设置。
