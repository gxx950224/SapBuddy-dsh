---
name: abap-debug
description: SAP ABAP ADT 调试工作流与安全红线：全自动无 GUI 调试（abap_debug_run，支持 PROG/P、CLAS、函数模块 FUGR/FF 及通用动态驱动）、交互式外部挂载与单步控制（abap_debug_session / abap_debug_control）、sy-batch 适配判断、写操作行号红线与不明 FM 确认规范。用户要求调试程序、打断点、抓运行时变量/内表、复现排障或单步跟踪时加载。
---

# ABAP ADT 调试技能（abap-debug）

> 适用场景：用户要求调试 ABAP 报表 / 类 / 函数模块 / 增强、抓运行时变量或内表数据、单步排查业务逻辑错误，或在生产/测试系统外部挂载定位问题。

## 一、工具分工（3 个高内聚工具）

| 工具 | 核心用途 |
| :--- | :--- |
| **`abap_debug_run`** | **全自动无 GUI 调试（首选）**：设断点 → 携带 `SAP-PASSPORT` 运行 `PROG/P`（`programrun`）、实现 `IF_OO_ADT_CLASSRUN` 的 `CLAS`（`classrun`）或 **函数模块 `FUGR/FF`（传 `funcParams`）** → 捕获堆栈/变量/内表 → 收尾（默认 `afterStop: "terminate"` 强杀）。报表传 `selectionParams`/`variant` 或调试函数模块时，自动走二合一通用驱动 `ZDBG_SAPBUDDY_RUNNER`；函数模块省略断点时默认停在调用结束处并返回 `GV_FUNC_OUT` / `GV_SUBRC`；`afterStop: "pause"` 可停在断点并直接移交 `abap_debug_control` 单步调试。 |
| **`abap_debug_session`** | **断点与交互会话管理**：`set_breakpoint`（设断点 / 试设检验某行是否可断）、`delete_breakpoint`、`list_breakpoints`、**`start_listen`（外部触发必用！后台非阻塞挂起 SAP 监听后立即返回，命中瞬间自动 attach）**、`attach`（等待命中或复用正在运行的后台监听）、`detach`（释放监听与会话）、`status`（检查是否正在 `listening` 或已 `attached`）。 |
| **`abap_debug_control`** | **交互单步与检查**：**`snapshot`（推荐！一次调用批量抓齐调用栈 + 多个 `variableNames` + 多个 `tableNames`，避免逐个循环查询浪费轮次与 Token）**、`step`（`stepInto` / `stepOver` / `stepReturn` / `continue` / `stepRunToLine` / `stepJumpToLine`）、`variables`（单个或批量 `variableNames`）、`table`（单个或批量 `tableNames`，内部 20 行/批加速）、`stack`、`set_variable`（受 `S_DEVELOP DEBUG 02` 控权）、`terminate`。 |

### 审批与权限说明
- 调试工具在**所有系统（开发/测试/生产）均开放**，不受 `readOnly` 与 `T000` 开发客户端守卫拦截，断点也不受 `Z*/Y*` 命名空间限制（可给标准程序/增强打断点）。
- **审批体验**：DSH 开启「完全权限（`danger-full-access`）」时不弹窗；普通模式下按「当前任务/会话 + 连接 ID」仅确认一次，批准后本会话该连接后续调试全部自动放行（且**批准调试绝不解锁代码写入权限**）。
- 代码写入（如在开发机部署驱动或改代码）仍严格走原有写门禁（仅限开发机 `C` 类 + `readOnly=false`）。

---

## 二、模式选择（先选对路，不瞎折腾）

| 场景 | 推荐模式 | 说明 |
| :--- | :--- | :--- |
| 无必填选择屏幕参数的报表（`PROG/P`）或 `IF_OO_ADT_CLASSRUN` 类（`CLAS`） | `abap_debug_run` 直跑 | 零 GUI，一步拿堆栈、变量和内表 |
| 带选择屏幕参数 / 变式的报表、或**函数模块（`FUGR/FF`）**（系统已部署 v2 通用驱动且账号有 `DEBUG 02` 权限） | `abap_debug_run` + `selectionParams`/`variant` 或 `funcParams` | 自动经 `ZDBG_SAPBUDDY_RUNNER` 注入参数并动态 `SUBMIT` / `CALL FUNCTION`（支持标量、深层结构、内表 JSON 入参），零新建程序、免改码 |
| 开发机带参报表，但未部署通用驱动或无 `DEBUG 02` 改值权限 | 降级：部署一次 `ZDBG_SAPBUDDY_RUNNER`，或复用**唯一固定 `$TMP` 壳程序** `ZDBG_SAPBUDDY_RUN` | **严禁按报表名建一堆 `ZDBG_SUBMIT_*` 垃圾程序！** 走现有写工具覆写该固定单名程序 |
| 外部系统真实请求（CRM/WMS/OData/RFC）或测试/生产机未部署通用驱动 | `abap_debug_session`：**`set_breakpoint` → `start_listen`（非阻塞）→ 通知用户触发 → 用户回复后 `status`/`attach`** | **严禁在通知用户触发前直接调用阻塞的 `attach`**（否则 `attach` 超时后 SAP 已撤掉监听，用户再去触发必断不住！） |
| 需要先自动跑到某断点、再人工决定怎么单步 | `abap_debug_run(..., afterStop: "pause")` → `abap_debug_control` | 命中后保持暂停并移交交互会话，排查完调 `abap_debug_session(action="detach")` |

---

## 三、调试前必做：三层适配判断 + 写操作红线（强制遵守）

在调用 `abap_debug_run` 执行任何程序或函数模块前，**必须先读目标源码**完成以下三项核查：

### ① `sy-batch` 分支位置判断（针对 SUBMIT 驱动）
通过 `programrun` + `SUBMIT` 运行时，内层报表的 `sy-batch` 可能为 `'X'`：
- `sy-batch` 分支在**取数之前**改动全局变量或选择屏幕参数（如 `CLEAR s_bstnk[]`、改 `p_*`）→ **不适配无 GUI 驱动**，改走 `abap_debug_session` 外部挂载（`set_breakpoint` → `start_listen` → 用户在 GUI 按 F8）。
- `sy-batch` 分支仅在**取数完成之后**（ALV 内表已填充完毕，仅用于存表/写日志/导出）→ **适配**，把断点选在取数完成之后、该分支之前，并用 `afterStop: "terminate"`。
- `CALL SCREEN` 在取数之后 → **适配**，断点在 `CALL SCREEN` 之前直接 `terminate`，不会报无 GUI 屏幕错误。

### ② 写操作红线（硬性原则）
断点行号**必须严格小于**以下任何写操作语句的行号，且 `afterStop` **默认并坚持使用 `"terminate"`**（绝不放行进入写库）：
- `COMMIT WORK` / `ROLLBACK WORK`
- 数据库表写语句：`INSERT` / `UPDATE` / `MODIFY` / `DELETE`（针对 DB 表而非内表）
- 写类 BAPI / FM：`BAPI_*_CREATE*`、`BAPI_*_CHANGE*`、`BAPI_*_SAVE*`、`BAPI_*_POST*`、`*_SAVE`、生成凭证/过账/写底表接口
- `CALL TRANSACTION`（可能触发写库或弹屏）

若**取数逻辑中夹带写操作、且无法在写操作之前停下** → **判为不适配自动执行**，不得运行 `abap_debug_run`（如实告知用户原因）。

### ③ 不明 FUNCTION 必须先问用户
遇到自定义或标准 `CALL FUNCTION`，如果仅凭名字和上下文无法确认是否会写业务数据（例如 `Z*_SYNC`、`Z*_UPDATE`、`Z*_POST` 或含义含糊的函数）：
- **不得自行假定只读**。
- 先把函数名、所在程序与行号、调用上下文列给用户确认；用户确认只读再继续，确认会写或不确定则判不适配。

---

## 四、断点选行与实测规范

1. **断点必须落在「数据已完整 + 任何写库/改全局变量/弹屏之前」**（例如填完 `GT_OUT` 后、`PERFORM frm_alv_display` 或 `CALL SCREEN` 之前）。
2. **断点行务必实测**：SAP 内核对 `PERFORM`、空行、注释行、部分复合语句会返回 `errorMessage`（REJ 拒绝）。不确定某行是否可断时，先调用 `abap_debug_session(action="set_breakpoint", ...)` 试设，确认无 `rejected` 再跑。
3. **跨对象断点**：`breakpoints` 支持通过 `program` + `objectType` 把断点设在被调用的报表、INCLUDE（`PROG/I` / `FUGR/I`）、类（`CLAS/OC`）或函数模块（`FUGR/FF`）中。
4. **批量读取省轮次**：停在断点需要核对多个变量、选择表或内表时，**必须优先调用 1 次 `abap_debug_control(action="snapshot", variableNames=[...], tableNames=[...])`** 全部取回，禁止逐个变量/内表循环调用。
5. **排查结束务必清理**：使用 `abap_debug_session` 外部挂载或 `afterStop: "pause"` 后，排查完毕必须调用 `abap_debug_session(action="detach")`（或 `abap_debug_control(action="terminate")`），避免残留 SAP 监听器或占用工作进程。

---

## 五、二合一通用动态驱动（按需读取，日常调试无需加载源码）

- 默认驱动名：`ZDBG_SAPBUDDY_RUNNER`（可通过 `runnerProgram` 覆盖），同时支持报表 `SUBMIT` 与函数模块动态 `CALL FUNCTION`。
- **完整 ABAP 源码独立存放在**：[references/zdbg-sapbuddy-runner.abap](references/zdbg-sapbuddy-runner.abap)（仅在首次部署或需要从 v1 升级到 v2 时按需读取；`abap_debug_run` 在检测到未部署或旧版时也会直接返回该源码）。
- **无 `DEBUG 02` 权限降级**：若返回 `status: "runner_inject_failed"` 且 `permissionDenied: true`（缺 `S_DEVELOP DEBUG ACTVT=02`）：
  - **开发机（可写）**：征得用户同意后，复用唯一固定 `$TMP` 壳程序 **`ZDBG_SAPBUDDY_RUN`**（严禁按目标对象另起新名）；
  - **测试/生产机（不可写）**：走 `abap_debug_session` 外部挂载（`set_breakpoint` → **`start_listen`** → 通知用户触发 → 回复后 `status`/`attach`）。
