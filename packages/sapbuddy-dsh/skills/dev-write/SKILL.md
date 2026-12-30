---
name: dev-write
description: >-
  编写/修改 ABAP 对象的唯一规范权威：命名（匈牙利前缀 + Clean ABAP）、中文文案与字段类型口径、
  拆 INCLUDE 激活纪律、编辑/激活路径红线、文本元素防覆盖规范，以及函数模块/函数组 Include/DDIC 结构/SUBMIT 取数专规。
  触发场景：创建/新建/修改/编写/重构 ABAP 代码、函数模块、表/结构、函数组 include、写 FORM、激活对象、维护主语言文本元素时。
  DO NOT USE FOR：纯代码模板查询 → abap-templates；深度重构/风格评审 → clean-abap；
  多语言翻译清单批量写入 → translate-workflow；改后传输清单核查 → abap-transport-check（本技能激活后自动衔接）。
disable: false
---

# 开发写入规范（dev-write）

> 本技能为项目**编码与写入规范**的唯一权威。写代码/写 SAP 对象前必须先遵循本技能。
> **按需加载**：涉及函数模块/函数组 Include、DDIC 结构或 SUBMIT 取数时，再按下方资源地图读取对应参考文件。

## 资源地图（按需加载）

| 涉及对象 / 场景 | 读取文件 |
| :--- | :--- |
| 函数模块（`FUGR/FF`）或函数组 Include（`FUGR/I` / 写 FORM） | [references/fugr-and-fm.md](references/fugr-and-fm.md) |
| DDIC 结构（`TABL/DS`）、`SUBMIT` 后台捕获 ALV 取数、Mermaid 图规范 | [references/ddic-and-submit.md](references/ddic-and-submit.md) |
| PP 标准 BAPI / FM（BOM、工艺路线、生产版本、工单、报工、MRP、ECN、重复制造及 PP 常用 MIGO/批次） | 加载 `sap-pp-bapi` 技能（优先标准 BAPI，禁止发明自定义 API，内部函数须警示） |
| 代码骨架与 BAPI 事务纪律 | 按需加载 `abap-templates` 技能 |
| 风格/质量深度审查 | 按需加载 `clean-abap` 技能 |
| 多语言翻译（非主语言文本池/屏幕/消息类） | 按需加载 `translate-workflow` 技能 |

## 中文文案规范（建议）

- 代码内可按业务需要使用中文文案；面向用户的提示/错误**优先**使用消息类（`MESSAGE e001(zmsg) WITH ...`）或文本元素（`TEXT-001`、Selection Text），便于维护与多语言翻译。
- 新增/修改主语言文本元素用 `manage_text_elements`（自动挂传输请求）；翻译成非主语言用 `translate_text_pool`。
- 技术性注释可用中文；中文硬编码不再作为工具写入阻断条件。

## 编码规范（默认：SAP Clean ABAP + 匈牙利前缀）

- **命名（保留匈牙利前缀，企业通行惯例）**：
  - 局部变量：`lv_`（基础类型）、`ls_`（结构/行）、`lt_`（内表）；`mv_` 实例属性、`gv_`/`gs_`/`gt_` 全局、`cv_`/`cs_`/`ct_` 常量；接口参数：`iv_`/`ev_`/`et_`/`es_`/`is_`/`it_`/`cv_`/`ct_`。
  - 命名须描述性、自解释（`lv_matnr` 而非 `lv_x`）。其余规范（方法短小、OO 优先、错误处理、SQL、注释、单测）遵循 `clean-abap`。
- **方法**：短小单一职责；3 个以内导入参数，超过 3 个用结构。
- **数据声明与 SQL**：尽量用 `DATA(...)` 行内声明；`SELECT` 显式字段列表（禁止 `SELECT *`）；`FOR ALL ENTRIES` 前必检非空。
- **字段类型建议**：
  - 优先使用标准 DDIC 数据元素（如 `matnr`、`bukrs`、`dmbtr`、`menge_d`、`datum`、`abap_bool`）；需要业务语义/复用约束且无标准元素时，可创建 Z 数据元素 + 域（`create_object_programmatically` `DTEL`/`DOMA`）。
  - `TYPES` / DDIC 结构字段使用裸内置类型（`c`/`n`/`i`/`p`/`string`/`char1` 等）时仅提示可考虑数据元素，不阻断写入；程序内局部变量允许裸类型；内表行类型优先 DDIC 结构。
- **错误处理与注释**：优先异常（`RAISE EXCEPTION`）；注释解释「为什么」而非「做什么」；关键逻辑配 ABAP Unit（`cl_abap_unit_assert`）。
- **拆 INCLUDE 报表结构（TOP/CLS/IMP，强制）**：
  - 本地类 `DEFINITION` 与 `IMPLEMENTATION` **必须在同一个 INCLUDE**。
  - 主程序薄壳化（只留 `REPORT` + `INCLUDE` 语句），激活时**只激活主程序（`PROG/P`）**，禁止单独激活 `PROG/I`。
  - 本地类方法内 `MESSAGE` 不用 `WITH` 子句（`MESSAGE TEXT-xxx TYPE 'S'`）。

## 编辑与写路径要点（强制）

- **编辑流程**：读源码 → `replace_string_in_abap_object`（唯一匹配）→ `get_abap_diagnostics` 检查 → `abap_activate` 激活。
- **函数组 Include 写路径（强制）**：编辑函数组内部程序（`L<FG><后缀>`，如 `LZBCG014F01`）必须用 `/sap/bc/adt/functions/groups/<函数组>/includes/<include>` 格式（禁止深挖 `/programs/includes/` 写通道）。
- **表/结构 DSL 写后必检（强制）**：写完表/结构 DSL 必须立即 `get_abap_diagnostics` + `abap_activate`；引用处报 "Unknown column name" 时先核对字段名与大小写拼写。
- **改后自动传输检查（非 `$TMP` 正式包，强制）**：所有对象激活通过后，直接自动加载并执行 `abap-transport-check` 技能（默认同时对比开发/测试/生产三环境），核查函数组 `UXX` 完整性与 DDIC/共用 INCLUDE 跨请求依赖，随完成汇报一并给出提测与上线的传输请求建议清单。

## 文本元素写入规范（manage_text_elements，强制）

- **先读后写**：调用 `manage_text_elements(action='update')` 前，必须先 `action='read'` 读取并备份当前完整的 `symbols` 和 `selections`。
- **禁止并行写入**：严禁在同一轮并行调用多次 `manage_text_elements(action='update')`（如同时更新 `symbols` 和 `selections`），必须串行执行，避免并发覆盖同一文本池资源。
- **选择文本（`selections`）必须全量传入**：更新 `category='selections'` 时，必须将**全部原有条目 + 新增/修改条目**一并传入（仅传新增条目会导致未传入的已有 `S_*`/`P_*` 选择文本被重置为 `?...`）。
- **写后必回读核验**：每次更新完成后，必须再调用一次 `manage_text_elements(action='read')`，逐项核对 `symbols` 与 `selections` 原有条目无丢失、无 `?...`，才可报告完成。
