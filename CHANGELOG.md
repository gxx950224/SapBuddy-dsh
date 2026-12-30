# Changelog

本文件记录 `sapbuddy-dsh` 的版本变更。版本号遵循语义化：次版本号（如 0.2.0）为新特性发布，修订号（如 0.1.7）为补丁/行为修正。

## 0.2.3 — 2026-12-30

### 新增：改后自动传输请求核查技能（`abap-transport-check`，技能总数 13 → 14）

- **新增 `abap-transport-check` 技能**：在开发系统修改/新建非 `$TMP` 正式包 ABAP 对象并激活通过后自动触发（也支持随时按请求号/对象名体检），默认通过 `connectionId` 同时并行比对开发（DEV）、测试（QAS）与生产（PRD）三环境状态，分别输出「进测试」与「进生产」的必传请求清单、导入顺序与低峰期提醒。
- **5 项防爆核查红线**：强制拦截函数组 `L<FG>UXX` 漏带同组新建/变更函数模块、DDIC/消息类/被调对象跨请求依赖、共用 INCLUDE 交叉影响、跨人未释放锁与 QAS/PRD 导入差，并支持运输副本（`TRFUNCTION = 'T'`）的 `CORR MERG` 合并清单漏单核验。
- **同步挂钩**：更新 `cordis.patch.yml`、`defaults/prompts/SYSTEM.md`、`preset/prompts/SYSTEM.md` 与 `dev-write` 技能，将改后自动传输核查纳入默认开发收尾流程。

### 优化：技能渐进披露瘦身、跨技能口径统一与防漂移测试

- **三大核心技能拆分 `references/`（主文件加载直省 77% Token，技术细节零丢失）**：
  - `abap-templates/SKILL.md`（768 行 → 32 行）拆分为 `references/report.md`、`function-module.md`、`class-oo.md`；
  - `sap-abap-skills/SKILL.md`（499 行 → 39 行）拆分出 `references/quick-reference.md` 并清理未安装外部技能噪音；
  - `dev-write/SKILL.md`（153 行 → 62 行）拆分出 `references/fugr-and-fm.md`、`ddic-and-submit.md`，同时补齐 `manage_text_elements` 防选择文本变 `?...` 四条强制规范。
- **消除规则冲突与实战防坑升级**：统一 `translate-workflow` 与 `dev-write` 的文本元素分工及中文/裸类型建议级口径；修复 `abap-explain` 与 `dev-write` 替换笔误；泛化 `abap-code-review` 并补充共用 INCLUDE、公共函数组 `UXX`、`TCURF` 换算因子、后台 BDC 表控定位等检查项；脱敏 `abap-wiki` 与 `translate-workflow` 内部示例。
- **单一真相源与自动化校验**：新增 `scripts/sync-skills.mjs` 同步脚本与 `packages/sapbuddy-dsh/test/skills-integrity.test.mjs` 单测（接入 `npm test`），清理残留 `.DS_Store`，确保 `packages/sapbuddy-dsh/skills` 与 `preset/skills` 长期零漂移。

## 0.2.2 — 2026-12-24

### 修复：适配 DSH 0.4.0-alpha.1 —— 移除已下线的 workflow 工具行

- DSH 0.4.0-alpha.1 已移除 workflow 工具及其执行引擎：`@deepseek-ai/dsh-workflow-ptc`、`@deepseek-ai/dsh-tool-workflow` 不再随 DSH 提供。SapBuddy 预设的 delegation 组仍声明这两行，预设挂载时被报 `never started`，在「设置 → Agent 预设」里显示「加载失败」并无法选中。
- 从 `packages/sapbuddy-dsh/cordis.patch.yml` 的 preset 中删除 `workflow-ptc` 与 `tool-workflow` 两个条目，并移除仅供它们使用的 `delegation.isolate.workflowEngine` 隔离配置。其余 delegation 行（tool-subagent-control / tool-subagent / tool-subagent-fork）保留。
- 修复后 SapBuddy 预设可在 DSH 0.4.0-alpha.1 下正常挂载，45 个 SAP 工具、13 个技能与提示词注入恢复。

## 0.2.1 — 2026-12-18

### 修复：常驻进程跨任务传输请求缓存隔离

- **按 `(connId, devClass, requestText)` 隔离共享传输请求**：在 `taskTransport` 中同时记录 `requestNumber` 与 `requestText`。当对象未锁定且未指定 `requestNumber` 时，传入**新的 `requestText`** 会强制自动创建独立传输请求并更新本需求缓存，彻底解决常驻 MCP 进程跨会话/跨任务误沿用上一任务请求的问题；同任务内传相同 `requestText`（或不传）仍继续复用同一请求。
- **释放请求自动清缓存**：`manage_transport_requests(action="release")` 释放成功后自动从进程内共享请求缓存移除对应请求号，避免继续沿用已释放请求。
- **补充回归单测**：覆盖跨任务新建请求、同描述复用、指定 `requestNumber` 后切换新 `requestText` 及释放清理场景。

## 0.2.0 — 2026-12-15

### 新增：直接 ABAP ADT 调试能力（3 个工具 + `abap-debug` 技能）

- **`abap_debug_run`（全自动无 GUI 调试）**：支持 `PROG/P`（`programrun`）、实现 `IF_OO_ADT_CLASSRUN` 的 `CLAS`（`classrun`）与函数模块 `FUGR/FF`（传 `funcParams` JSON 入参）；带选择屏幕参数/变式或函数模块调试时，自动通过二合一通用动态驱动 `ZDBG_SAPBUDDY_RUNNER` 运行期注入 `LV_PAYLOAD` 并动态 `SUBMIT` / `CALL FUNCTION`（零 `$TMP` 垃圾程序蔓延）；支持 `afterStop: "terminate" | "continue" | "pause"`（默认 `terminate` 强杀防落库）。
- **`abap_debug_session`（断点与外部挂载）**：支持设/删/查断点，新增**非阻塞 `start_listen`**（后台挂起 SAP 调试监听并立即返回，命中瞬间自动 attach，彻底解决同步 `attach` 超时撤监听问题）、`attach`、`detach` 与清晰的 `status`（区分 `attached` / `listening` / `not_listening`）。
- **`abap_debug_control`（交互单步与批量快照）**：新增 **`snapshot` 一次调用批量读取调用栈 + 多个变量 + 多个内表**，内表读取改为 20 行/批并发加速并自动兼容选择表 `[]` 后缀；同时支持单步（`stepInto`/`stepOver`/`stepReturn`/`continue`/`stepRunToLine`/`stepJumpToLine`）、`variables`、`table`、`stack`、`set_variable`、`terminate`。
- **全系统开放与权限隔离**：调试工具全系统（开发/测试/生产）可用，不受 `readOnly`、`T000` 开发客户端守卫及 `Z*/Y*` 命名空间限制；采用独立非池化 ADT 客户端，避免阻塞主读写池；调试审批按 `(session, connectionId)` 严格隔离，绝不解锁代码写入。
- **新增 `abap-debug` 技能**：内置三层适配判断（`sy-batch`、写操作红线、不明 FM 确认）与 SOP；通用驱动 ABAP 源码独立存放于 `skills/abap-debug/references/zdbg-sapbuddy-runner.abap` 按需读取，节省上下文 Token。

### 新增：对话内多系统跨连接与一键切换（`switch_sap_connection`）

- **`get_connected_systems`** 改为并行探测并列出全部已配置 SAP 系统（含客户端号、`T000` 写权限、只读策略与当前默认标记）。
- **新增 `switch_sap_connection` 工具**（41 → **45 个工具**）：可在对话任务内直接从 800 正式环境查数/调试后一键切换到 100 开发环境改代码，无需手工去设置页切换；同时支持在任意工具中直接传 `connectionId`（支持连接 ID / 显示名称 / 唯一客户端号）跨系统操作。
- 连接级 `readOnly`、`T000` 开发客户端守卫、连接池与调试审批仍按目标连接严格隔离。

### 体验优化：审批弹窗与完全权限适配

- DSH 会话开启「完全权限（`danger-full-access`）」时自动跳过代码写与调试审批弹窗（硬安全规则如 `readOnly`、`T000`、命名空间、`abap_wiki` 只读仍强制生效）。
- 普通模式下，**写审批改为会话级一次同意**（同一任务内修改多个程序不再重复弹窗），并发批次同类工具自动合并为单次弹窗；调试审批按 `(session, connectionId)` 一次同意，与写授权完全隔离。

## 0.1.7 — 2026-11-19

### `analyze_abap_dumps` 重构：SNAP 列表 + ADT 标准单条详情

- **列表（`list_dumps`）改为直查 ST22 底层表 `SNAP`**：按 `DATUM / UZEIT`（日期+时间）与 `UNAME`（用户）下推过滤，**只查当前 SAP 连接对应的客户端（MANDT）**；单页 ~200ms。默认返回最多 **100 条**（上限 100）。不再调用会渲染整页详情的 ADT dumps feed（该 feed 在大 dump 量生产系统上 45s~120s 超时）。
- **单条详情（`analyze_dump`）改为调用 ADT 标准 dump 详情端点** `/sap/bc/adt/runtime/dump/{id}/formatted`（只渲染一条，~200ms），返回与 ST22 同款的标准结构：类别 / 运行时错误 / 异常 / ABAP 程序 / 短文本 / 发生了什么 / 错误分析 / 如何更正。任何错误类型通用，**不再需要按 dump 类型写解析**；并附上 SNAP 取到的出错源码行（行号±2）。同时间窗的 SNAP 分段渲染保留为老系统（无该端点）回退。
- ADT dump id 由 SNAP 头部行拼出：`时间戳14 + AHOST(补32) + UNAME(补12) + client(补3) + MODNO(补4)`。
- 列表与详情均**只按当前连接的 client**，移除“所有客户端 / allClients”开关。

### 修复（上一版 0.1.6 至今）

- `analyze_abap_dumps` 的 FQL 上界算子误用 `lessThan`（ADT 无此算子，实测 400 `Data is invalid and could not be converted`），改为 `less`。
- `sapTimeZoneOffset` 解析 dump 时间窗时为必填；在 `connections.example.json` 补 `+08:00` 示例，需在各连接配置中填写真实偏移（如 `+08:00`）。
- 时间戳提取兼容真实 dump id（`/sap/bc/adt/vit/runtime/dumps/...` 前缀）。

## 0.1.6

- ADT `400 Session timed out` 会话自愈（清 cookie、重登录、非 stateful 重试一次，仍失败清池）。
- 工具错误信息附带 HTTP 状态与 SAP 原文。
- `manage_text_elements` 对函数组（FUGR）改为本地提示，避免无意义 ADT 请求。

## 0.1.5

- DSH 加载加固、`engines >= 0.2.2-rc.1`、新增 `sap-pp-bapi`。
