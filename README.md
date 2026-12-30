# SapBuddy × DeepSeek Harness

[![npm](https://img.shields.io/npm/v/sapbuddy-dsh)](https://www.npmjs.com/package/sapbuddy-dsh) [GitHub](https://github.com/gxx950224/sapbuddy-dsh)

SapBuddy 的 DeepSeek Harness 插件：45 个 SAP ABAP 工具、14 个技能、SapBuddy agent preset 和 SAP 连接设置页。支持对象搜索与读码、代码修改、语法诊断与激活、**ABAP ADT 直接调试**、**对话内多系统切换**、DDIC、传输请求及文本维护。技能现为 14 个，含 `abap-debug`（全自动与外部挂载调试）、`abap-transport-check`（非 `$TMP` 改后自动三环境对比并生成提测/上线传输请求建议清单）、`sap-fs`（功能规格 FS）、`grilling`（经 sap-fs 加载的追问）、`sap-reports`（经「SAP 报表」插件的 `sap_reports` 工具查询报表，需另装该插件）以及 `sap-pp-bapi`（PP 标准 BAPI/FM 目录，写 PP 相关 FS 或 PP 对象 ABAP 时加载）。

## 安装与升级

在 DSH 的插件管理页添加：

```text
sapbuddy-dsh@0.2.3
```

或者使用 DSH 命令行：

```bash
dsh plugin --profile desktop add sapbuddy-dsh@0.2.3
```

安装或更新后完整退出并重启 DSH，在设置页配置 SAP 连接，新建会话选择 **SapBuddy**。需要 Node.js 22+ 和兼容的 DSH，宿主依赖要求见[插件 package.json](packages/sapbuddy-dsh/package.json)。

请使用统一包 `sapbuddy-dsh`，不要同时启用同功能的作用域包或旧拆分插件。连接凭据、Memory 和已存在的自定义提示词不会被默认文件覆盖。

## 激活核对

激活阶段报错后，工具仍会核对 active 源码与实时未激活对象清单。只有确认本次源码已生效、目标及相关对象没有未激活版本时，才清零该对象连续失败计数，本次也不再登记审计失败。INCLUDE 的原始报错仍作为诊断保留。

旧 active 版本、相关对象仍未激活或状态查询失败不会被当作成功。详见[插件使用说明](packages/sapbuddy-dsh/README.md)。

## 连接配置与排查

在 **设置 → SAP 连接** 中填写主机时须带协议，且与端口一致：HTTP 端口（常见 8000）用 `http://<host>:8000`，HTTPS 端口（常见 44300）用 `https://<host>:44300`。客户端号即 `sap-client`，须与目标客户端一致，否则会 401。语言不确定时填 `EN`；内网自签证书可勾选「允许自签名证书」。

设置页的 **测试** 与真实 SAP 工具同源。401 时核对客户端号、账号与语言；403/404 多为 ADT 权限或服务未开通。详见[插件使用说明](packages/sapbuddy-dsh/README.md)。

## 连接切换与会话自愈

切换或保存 SAP 连接后，插件立刻作废进程内池化的 ADT 客户端，下一次调用按新配置重新登录；写序列进入前还会刷新会话，识别到 CSRF/会话失效时重建连接并重试一次。因此切换系统后不会再出现"读源码正常、写入一直报 `CSRF 令牌验证失败`、必须重启 DSH"的情况，详见[插件使用说明](packages/sapbuddy-dsh/README.md)。

0.2.3：新增 **`abap-transport-check` 技能**（13 → 14 个技能，非 `$TMP` 改后自动并行对比 DEV/QAS/PRD 三环境，拦截函数组 `UXX` 漏带同组函数、运输副本 `CORR MERG` 漏合与跨请求依赖并生成提测/上线请求清单）；将 `abap-templates` / `sap-abap-skills` / `dev-write` 拆分为渐进披露 `references/`（主文件瘦身 77%）、统一跨技能口径、泛化脱敏并新增技能同步脚本与一致性单测。

0.2.2：适配 DSH 0.4.0-alpha.1——移除 DSH 已下线的 `workflow-ptc` / `tool-workflow` 预设条目与 `workflowEngine` 隔离配置，修复 SapBuddy 预设加载失败（never started）。

0.2.1：修复 **传输请求共享缓存跨任务串用问题**——`taskTransport` 新增 `requestText` 绑定与匹配，未指定 `requestNumber` 且传入新 `requestText` 时强制自动新建独立请求（同描述仍复用），并在 `manage_transport_requests(action="release")` 释放后自动清理缓存。

0.2.0：新增 **ABAP ADT 直接调试**（`abap_debug_run` / `abap_debug_session` / `abap_debug_control` + `abap-debug` 技能，支持报表/类/函数模块全自动调试、非阻塞 `start_listen` 外部挂载、`snapshot` 批量读栈/变量/内表与二合一通用动态驱动 `ZDBG_SAPBUDDY_RUNNER`）；新增 **对话内多系统跨连接与一键切换**（`get_connected_systems` 列全部系统 + `switch_sap_connection`，支持按 ID/名称/客户端号在 800 测数据后直转 100 开发）；优化审批体验（DSH 完全权限免弹窗，普通模式任务内一次同意覆盖多程序修改，并发批次合并弹窗）。

0.1.7：`analyze_abap_dumps` 重构——**列表直查 SNAP（ST22 底层表）**，按当前连接 client 过滤、带日期/时间/用户条件、默认最多 100 条；**单条详情走 ADT 标准 dump 端点** `/sap/bc/adt/runtime/dump/{id}/formatted`，返回 ST22 同款标准结构（类别/运行时错误/异常/程序/短文本/发生了什么/错误分析/如何更正），任何 dump 类型通用，不再需要按类型解析。并修复上一版 FQL `lessThan` 算子笔误（应为 `less`）与 `sapTimeZoneOffset` 必填配置。

0.1.6：SAP ICM 对失效 ADT 会话返回的 `400 Session timed out` 会自动清 cookie、重新登录并重试一次（非 stateful）；若仍失败则清池，避免坏客户端常驻。错误信息会附带 HTTP 状态与 SAP 原文。`manage_text_elements` 对函数组（FUGR）改为本地提示，不再向 ADT 发无意义请求。

## 仓库结构

- `packages/sapbuddy-dsh/`：npm 发布的统一包，包含运行代码、类型声明、默认提示词、技能与激活回归测试。
- `packages/sapbuddy-tools/`、`packages/sapbuddy-settings/`、`packages/sapbuddy-settings-ui/`：保留的拆分包开发代码；当前统一包安装不依赖这些目录的构建流程。
- `preset/`、`overlays/`、`scripts/`、`docs/`：拆分包的开发与集成资源；使用统一包时以其包内 `cordis.patch.yml` 和使用说明为准。

## 开发验证

统一包维护的是已构建发布代码，不包含对应的完整 TypeScript 构建树。修改后在其目录执行回归与打包检查：

```bash
cd packages/sapbuddy-dsh
npm test                      # 激活核对 + 连接会话 + 连接配置接线 + 连接探测 + 设置页 bundle
npm pack --dry-run --ignore-scripts
```

回归测试需要 Node.js 24+，模拟 SAP 响应，不执行真实 SAP 写入。实际 SAP 系统的联机验收需要单独完成。

本地改完还没发布时，可以直接把 `packages/sapbuddy-dsh` 打成 tgz 装进 profile：

```bash
cd packages/sapbuddy-dsh
npm pack --ignore-scripts                      # 生成 sapbuddy-dsh-0.2.3.tgz
dsh plugin --profile desktop add ./sapbuddy-dsh-0.2.3.tgz
```

安装后完整退出并重新启动 DSH 生效。

## 配置与保护

连接在 DSH 的 **设置 → SAP 连接** 中管理。配置根默认是 `<DSH_HOME|~/.dsh>/.agent-presets/sapbuddy/`，可通过 `SAPBUDDY_HOME` 覆盖。

写入受只读配置、开发客户端、Z/Y 命名空间和人工授权约束。不要把 SAP 凭据、令牌或用户连接配置提交到本仓库。

## 许可证

MIT。工具实现来自 [SapBuddy](https://github.com/gxx950224/sapbuddy)。

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
