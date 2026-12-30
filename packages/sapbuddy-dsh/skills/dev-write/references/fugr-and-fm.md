# 函数模块（FUGR/FF）与函数组 Include（FUGR/I）写入规范

> 本文件为 `dev-write` 技能的专项参考，所有条款均经真机验证，创建/修改函数模块或函数组 Include 时强制遵守。

## 一、函数模块写入规范（FUGR/FF，强制）

- **对象**：函数组（`FUGR`）与函数模块（`FF`）是两个对象。先 `create_object_programmatically`（`objectType=FUGR`）建函数组，再建函数模块（`objectType=FF` + `parentName=<函数组名>`）。
- **写源码用 `fullSource` 一步写入**：`replace_string_in_abap_object` 传 **`fullSource`=完整源码**（`FUNCTION` 行 + 参数段 + 独立 `.` + 函数体 + `ENDFUNCTION.`）。不要先读空模板、不要构造 `oldString`、不要数模板空行——服务器自动提取参数进接口（SE37），工具自动做多项修正。
- **`FUNCTION` 行不带句点**：`FUNCTION ZFM_X` 后直接换行写参数段；写成 `FUNCTION ZFM_X.` 会残留模板头、参数区提前结束（工具自动移除句点，但请规范书写）。
- **参数用真实声明，禁止用 `*"` 注释**：`*"  IMPORTING VALUE(...)` 不会被提取进接口（工具拦截）。按下方模板写真实声明。
- **返回表用 `TABLES` 段 + `LIKE`**：`TABLES ET_MARC LIKE MARC`（函数体 `INTO TABLE @ET_MARC`）；**禁止** `TYPE STANDARD TABLE OF <表>`（SAP 报 `Parameter OF declares no type`）。
- **⚠️ Open SQL 里接口参数必须带 `@`**：`WHERE WERKS = @IV_WERKS`、`INTO TABLE @ET_MARD`——不带 `@` 报 `must be escaped using @`。
- **`TYPE` 后可以是数据元素/表类型，也可以是表/结构**：`TYPE MARC`、`TYPE ZAIG_TEST02_S` 引用结构/表本身均合法。仅当本意是传**单个字段值**时才须用数据元素：工厂字段用 `WERKS_D`（不是 `WERKS`，`WERKS` 是 INTTAB 结构）、物料用 `MATNR`。拿不准先 `search_abap_objects` 确认。
- **激活**：函数组激活**不连带**函数模块——`abap_activate(objectName=<函数模块名>, objectType=FUGR/FF)` 单独激活函数模块；工具会自动按顺序先激活 FORM Include → 主程序 `SAPL<fg>` → 函数模块。
- **函数模块内不要定义 `FORM`**（报 `DATA is unexpected`），`FORM` 写在函数组 `L<FG>F01` Include 中。

### 完整模板（真机验证可激活）

```abap
FUNCTION ZFM_MARD
  IMPORTING
    VALUE(IV_WERKS) TYPE WERKS_D
    VALUE(IV_MATNR) TYPE MATNR
  TABLES
    ET_MARD LIKE MARD.

  SELECT *
    FROM MARD
    WHERE WERKS = @IV_WERKS
      AND MATNR = @IV_MATNR
    INTO TABLE @ET_MARD.
  IF SY-SUBRC <> 0.
    CLEAR ET_MARD.
  ENDIF.

ENDFUNCTION.
```

---

## 二、函数组 Include（FUGR/I）写入规范（强制）

> 函数组里放 FORM 的子程序块（如 `L<FG>F01`）。工具已支持创建/写入/激活，直接操作，不要绕道建普通 INCLUDE。

- **创建**：`create_object_programmatically`（`objectType=FUGR/I`，`name=L<函数组><后缀>`，`parentName=<函数组名>`，缺 `parentName` 会被拦截）。创建后服务器自动在主程序加 `INCLUDE <名>.`。
- **命名后缀**：必须是标准 3 字符（`TOP`/`UXX`/`F01`/`U04`/...）。**后缀不能是纯数字**（如 `L<FG>01`）——SAP 会静默拒绝（返回成功但对象不存在）。
- **写入 FORM**：`replace_string_in_abap_object` 用函数组通道 `fileUri=/sap/bc/adt/functions/groups/<函数组>/includes/<include>` + `fullSource` 直接写 `FORM ... ENDFORM.`。不要写 `IMPORTING`/`TABLES` 函数参数段。
- **⚠️ FORM 参数不能内联声明表类型（关键坑）**：FORM 参数段（`TABLES`/`USING`/`CHANGING`）写 `CT_MARD TYPE STANDARD TABLE OF MARD` 会被 SAP 按结构字段展开成多个形式参数，PERFORM 侧报 `Different number of parameters in FORM and PERFORM`。正确写法：**先在 Include 顶部定义表类型 `TYPES: tt_mard TYPE STANDARD TABLE OF MARD.`，FORM 参数引用 `TYPE tt_mard`**（如 `CHANGING CT_MARD TYPE tt_mard`）。
- **函数模块调用 FORM**：直接写 `PERFORM <form> ...`，**不要写 `IN PROGRAM`**（同一函数组内 FORM 与函数模块编译进同一主程序）。
- **⚠️ 函数模块 `TABLES` 参数是带表头行的表（关键坑）**：`TABLES ET_MARD LIKE MARD` 的 `ET_MARD` 是表头行。函数模块内 `PERFORM` 把整表传给 FORM 表参数必须写 `ET_MARD[]`（整表）；写 `ET_MARD` 报 `ET_MARD is the header line of table ET_MARD[]`。Open SQL 写整表用 `INTO TABLE @et_mard`。
- **FORM 必须先激活（关键）**：函数模块写源码与激活都按函数组的激活态编译——FORM Include 未激活会导致 `FORM ... does not exist`。只激活主程序不会固化 Include，必须激活 Include 本体（`replace_string_in_abap_object` 写函数组 Include 后及 `abap_activate` 激活 `FUGR/FF` 时工具已自动处理）。改名/改签名 FORM 时须同步更新引用函数模块。
- **激活**：`abap_activate`（`objectType=FUGR/I`）直接激活。
