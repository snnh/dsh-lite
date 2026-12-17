---
description: "右侧边栏的性能面板：运行模式、内存预算、活动任务与宿主机诊断。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-runtime-governor

[English](README.md) | 中文

## 概述

`dsh-client-ui-runtime-governor` 在右侧边栏新增「运行时治理」标签页。面板通过 `/runtime-governor` RPC 通道读取宿主机诊断，展示宿主机内存、活动任务、进行中的模型请求、轮次 p95，以及基于最近 300 帧滑动窗口计算的浏览器 FPS 中位数、p95、掉帧数与堆数据，支持取消活动后台任务，并直接编辑 `runtime-governor` 配置项、立即在宿主机生效。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

通过 web-app 清单加载本插件。它需要 `slots`、`locale`、`sidebarRight`、`sidebarRightTabs`、`connection` 与 `configForms` 客户端服务，以及提供诊断与配置写入的宿主机 `@deepseek-ai/dsh-runtime-governor` 插件。标签页以 `runtime-governor` 类型注册，并在引导页提供名为「运行时治理」的入口。标签类型与客户端服务的接入步骤见[右侧边栏](../ui-sidebar-right/README.zh.md)与[设置服务](../ui-settings/README.zh.md)。

标签页挂载且连接处于已连接状态时，实时监控每 2000 毫秒向 `/runtime-governor` 的 `snapshot` 发起轮询。暂停监控、卸载标签页、断线或卸载插件都会中止在途请求。面板提供本地化的未连接、加载中、无效快照、无权限与读取失败状态，同时保留上一次快照供查看。

配置区通过 `ctx.configForms.get("runtime-governor")` 与当前已接受的命名空间修订号，以热应用方式编辑 `mode`、`memoryBudgetEnabled`、`memoryBudgetMb`（512–32768）、`rssWatchdogMb`（0 表示关闭看门狗）、`sessionCacheIdleMinutes`（0–1440，默认 10）以及高级 `jobConcurrency` 覆盖项（1–8）。performance 模式忽略空闲上限（不逐出）；balanced 使用配置值（0 关闭逐出）；memory 最多 3 分钟（0 按 3 分钟处理）。写入被拒绝时会重新加载已保存设置并提供重试；传输失败时显示错误状态。活动后台任务列表发送带任务 id 与可选 owner 的 `cancel-job` 请求，并应用返回的快照。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕——点击展开</summary>

浏览器侧通过插件 fiber 的 effect 注册词典、右侧边栏标签类型与 keyed `sidebar.right.pane.tab` 主体，卸载时这些贡献会一并移除。插件持有一个监控器，订阅连接状态并统一协调轮询、任务取消与面板挂载生命周期。FPS 采样使用最近 300 个帧间隔的滑动窗口：`requestAnimationFrame` 时间戳进入该窗口，计算帧率中位数（`fps50`）与 p95、累计帧间隔超过 33 ms 的掉帧数以及窗口采样帧数，并每秒向界面发布一次；浏览器堆数据在安全类型检查后读取 `performance.memory`，DOM 节点数使用 `document.getElementsByTagName("*").length`。

| 文件 | 角色 |
| --- | --- |
| `src/client/index.ts` | 服务注入、词典、标签类型与主体注册以及配置写入接线 |
| `src/client/protocol.ts` | 客户端侧线协议常量、快照类型与 RPC 响应校验 |
| `src/client/monitor.ts` | 轮询生命周期、连接状态门控、任务取消与旧快照防护 |
| `src/client/metrics.ts` | 滑动窗口帧间隔采样、浏览器堆与 DOM 读取以及显示格式化 |
| `src/client/RuntimeGovernorPanel.tsx` | 面板分区、热应用配置表单与冲突重试 |
| `src/client/NumberSettingField.tsx` | 在失焦或回车时提交的本地化整数输入 |
| `src/client/locales.ts` | 八种语言的 `runtimeGovernor` 命名空间文案 |

</details>

-----

<a id="model-experience"></a>
## 模型体验

无。本包为人类渲染宿主机诊断与配置控件，不注册任何提示词、消息、schema、流或工具结果。

#### KV 缓存影响

无；本包从不组装或发送 provider 请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **浏览器堆数据取决于浏览器引擎**——`performance.memory` 仅 Chromium 系浏览器提供；其他引擎显示本地化的堆不可用文案，DOM 与 FPS 读数仍继续更新。
- **FPS 采样依赖已挂载的面板**——帧间隔采样器仅在面板挂载且实时监控开启时运行并跟踪最近 300 个帧间隔与累计掉帧数，后台标签页可能节流动画帧。
- **宿主机诊断需要所有者权限**——宿主机以 `runtime-governor/forbidden` 拒绝非所有者调用，面板显示本地化错误及错误码。
- **provider 计数仅表示进行中**——DSH 没有集中式 provider 队列，provider 分区只报告当前请求数而非排队任务。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作语境——点击展开</summary>

无。

</details>
