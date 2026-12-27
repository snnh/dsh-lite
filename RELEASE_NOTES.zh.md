# v0.4.0-rc.1-lite.1

本次 dsh-lite 发布把 fork 迁移到上游 DeepSeek Harness `0.4.0-rc.1`，并保持上游包版本线不变。

## 上游基线

- 基于 DSH `0.4.0-rc.1` 合并上游 0.3 与 0.4 的插件、会话、工具和客户端改动。
- 要求 Node.js `^24.22.3` 或 `>=26.13.1`。

## Fork 能力

- **图片 URL：** `read_image` 除 `file_path` 外也接受公开 HTTP(S) `url`。URL 读取会固定 DNS、逐跳复验重定向、要求图片内容类型、执行超时/重定向/字节上限，并返回结构化 `IMAGE_URL_*` 错误。
- **Timeline：** 支持在面板中新增和删除任务。Timeline 报告与 Auto Review 通过上游 auxiliary-model 槽位配置模型路由。
- **会话导出：** 在 UI 中把会话日志导出为自包含 HTML。
- **Agent instructions：** 默认每次可见对话只注入一次工作区指令；`refreshInstructions: true` 可恢复基于文件操作的发现、变更/删除通知、恢复会话核对与执行主机刷新。
- **Runtime governor：** 提供运行时模式与性能面板，由 base 与 web bundle 挂载。
- **默认 Web profile：** 新建 Web profile 包含 `@snnh/dsh-llm-service-lite` 0.5.1；随附插件兼容性豁免现已覆盖运行时 `0.4.0-rc.1`。

## 0.4 迁移说明

- Timeline 的 `reportProvider`、`reportModel`、`reportReasoningEffort` 与 Auto Review 的 `provider`、`model`、`reasoningEffort` 为已退役配置字段。请迁移到对应的 `auxiliary-model-timeline-report` 或 `auxiliary-model-auto-review` 条目；旧字段会被拒绝并提示迁移方式。
- 已有 profile 的 bundle 列表保持不变。要在已有 Web profile 中加入 `llm-service-lite`，把 `@snnh/dsh-llm-service-lite` 加入该 profile 的 `cordis.patch.yml` 中的 `dsh.profile.bundles`。
- 上游 0.4 alpha 升级指南仍位于 `docs/upgrade-guide/v0.4.0-alpha.*`。

## 性能

- 降低输出截断、上下文摘要、压缩与 LLM 请求投影中的内存保留；`Session.deriveMessages` 改用索引循环。
- 本地构建门禁通过直连 Node 执行简单 `tsx`/`node` package script（保留 pnpm 回退）、共享 Markdown 解析并移除重复 Web 构建步骤来加快启动。

## 验证

- `typecheck`：5/5 门禁通过（TypeScript 7）；
- 目标测试：728 通过；1 个 POSIX `chmod 000` 用例需要非 root 用户才能让文件不可读。
