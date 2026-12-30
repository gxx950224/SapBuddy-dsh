# DDIC 结构（TABL/DS）、SUBMIT 捕获 ALV 与 Mermaid 规范

> 本文件为 `dev-write` 技能的专项参考，所有写入条款均经真机验证。

## 一、结构（TABL/DS）写入规范（强制）

> 结构用 `create_object_programmatically`（`objectType=TABL/DS`）+ `replace_string_in_abap_object` 写 DSL 源码（`define structure ZXXX { ... }`）。写错服务器直接拒绝保存。

- **增强注解必须用点号形式**：`@AbapCatalog.enhancement.category : #NOT_EXTENSIBLE`。**禁止**写 `enhancementCategory : [#NOT_EXTENSIBLE]`（那是 CDS 视图写法，结构保存报 `Can't save due to errors in source`）。
- **数量字段（QUAN）必须加单位注解**：QUAN 字段（如 `menge_d`）上方独占一行写 `@Semantics.quantity.unitOfMeasure : 'mara.meins'`。
- **字段类型引用数据元素**：`vbeln : vbeln_va;`、`stock : menge_d;`（字段名与类型名一致时也要写全）。
- **保存自检以读回为准**：服务器读回会规范化格式（字段名小写、注解统一、空行调整），只要关键字段落库即写入成功。
- **函数模块结构参数 `TYPE` 与 `LIKE` 都合法**：`EXPORTING VALUE(ES_STOCK) TYPE ZAIG_TEST02_S`（或 `LIKE ZAIG_TEST02_S`）。仅传单字段值时避免误用表/结构名（如工厂用 `WERKS_D` 而非 `WERKS`）。

---

## 二、调用报表取数（SUBMIT + 后台捕获 ALV，强制）

> 用户要求"调用报表 XXX 取数 / `SUBMIT XXX WITH ... AND RETURN`"时，直接按此模式写，**不要临场设计、不要反复深挖被调报表源码**。

- **核心机制（真机验证）**：多数报表没有 `EXPORT TO MEMORY`，直接 `SUBMIT` 拿不到数据。正确姿势是**后台捕获 ALV 显示数据**：
  1. `CL_SALV_BS_RUNTIME_INFO=>SET( EXPORTING DISPLAY = ABAP_FALSE METADATA = ABAP_FALSE DATA = ABAP_TRUE ).` —— 设置后台运行、禁止 ALV 显示
  2. `SUBMIT <报表> WITH <参数> AND RETURN.` —— 普通参数用 `WITH <param> = <值>`；选择条件用 `WITH <selopt> IN <变量>`
  3. `CL_SALV_BS_RUNTIME_INFO=>GET_DATA_REF( IMPORTING R_DATA = <数据引用> ).` —— 取数据引用，`ASSIGN <数据引用>->* TO <字段符号>` 后 `LOOP` 处理（用 `MOVE-CORRESPONDING` 映射到目标结构）
  4. 最后 `CL_SALV_BS_RUNTIME_INFO=>CLEAR_ALL( ).` 清理，避免影响后续 ALV
  - 该机制对函数式 ALV（`REUSE_ALV_GRID_DISPLAY_LVC`）和 OO ALV（`cl_salv_table`）都能捕获。
- **⚠️ 不要研究被调报表内部**：禁止再读被调报表的 ALV 实现/FORM 源码去验证"能不能用"（只查被调报表的选择屏幕参数名即可）。

---

## 三、Mermaid 图规范（生成时遵守）

- 节点文本含中文、空格、括号、特殊符号（`→` `/` `+` 等）时**必须用双引号包裹**：`A["入口 IS_DATA (抬头+行项目)"]`、`D{"判断 TCODE"}`。
- 边标签含中文用引号：`A -->|"调用接口"| B`。
- 图首行声明受支持类型（`flowchart TD` / `sequenceDiagram` 等）；生成后用 `validate_mermaid_syntax` 校验。
