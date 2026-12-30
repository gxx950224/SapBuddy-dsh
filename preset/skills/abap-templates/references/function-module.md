# ABAP 函数模块开发参考

> 命名与编码规则以 `dev-write` 技能（Clean ABAP + 匈牙利前缀）为唯一权威；函数模块真实写入接口规则（`FUNCTION` 行不带句点、禁止 `*"` 注释声明参数、`TABLES ... LIKE` 等）见 `dev-write/references/fugr-and-fm.md`。
> 函数模块命名：`Z_<模块>_FM_<描述>`；函数组命名：`Z<模块>G<3位编号>`。

## 函数组结构

```abap
FUNCTION-POOL zmmg001.

" 全局数据声明（可选，尽量避免）
DATA: gv_initialized TYPE abap_bool.

" 子程序声明（可选）
FORM f_init.
ENDFORM.
```

## 完整函数模板（ADT 真实参数声明风格）

```abap
FUNCTION z_mm_fm_get_material
  IMPORTING
    VALUE(iv_matnr) TYPE matnr
    VALUE(iv_werks) TYPE werks_d OPTIONAL
  EXPORTING
    VALUE(es_mara) TYPE mara
    VALUE(es_marc) TYPE marc
    VALUE(es_return) TYPE bapiret2
  TABLES
    et_mard LIKE mard OPTIONAL
  EXCEPTIONS
    material_not_found
    plant_not_found
    invalid_input.

  " 输入校验
  IF iv_matnr IS INITIAL.
    RAISE invalid_input.
  ENDIF.

  " 读取物料主数据（显式字段列表，禁止 SELECT *）
  SELECT SINGLE matnr, mtart, matkl, meins
    FROM mara
    INTO CORRESPONDING FIELDS OF @es_mara
    WHERE matnr = @iv_matnr.

  IF sy-subrc <> 0.
    MESSAGE e001(zmm) WITH iv_matnr INTO DATA(lv_msg).
    es_return = VALUE #( type = 'E' id = 'ZMM' number = '001' message = lv_msg ).
    RAISE material_not_found.
  ENDIF.

  " 读取工厂数据
  IF iv_werks IS NOT INITIAL.
    SELECT SINGLE matnr, werks, dispo, beskz
      FROM marc
      INTO CORRESPONDING FIELDS OF @es_marc
      WHERE matnr = @iv_matnr AND werks = @iv_werks.

    IF sy-subrc <> 0.
      RAISE plant_not_found.
    ENDIF.
  ENDIF.

  " 读取库存数据
  SELECT matnr, werks, lgort, labst, umlme
    FROM mard
    INTO CORRESPONDING FIELDS OF TABLE @et_mard
    WHERE matnr = @iv_matnr.

ENDFUNCTION.
```

## 参数类型详解

### IMPORTING 参数
```abap
  IMPORTING
    VALUE(iv_matnr) TYPE matnr               " 必填
    VALUE(iv_werks) TYPE werks_d OPTIONAL    " 可选
    REFERENCE(is_data) TYPE zfis_data        " 引用传递（结构）
```

### EXPORTING 参数
```abap
  EXPORTING
    VALUE(ev_count) TYPE i                   " 计数：可用数量类数据元素，也允许 TYPE i
    VALUE(es_header) TYPE zfis_header
    REFERENCE(et_data) TYPE zfitt_data
```

### TABLES 参数
```abap
  TABLES
    et_items LIKE zfis_items                 " ADT 写入 TABLES 需用 LIKE <结构/表>
    et_log LIKE bapiret2 OPTIONAL
```

### CHANGING 参数
```abap
  CHANGING
    VALUE(cv_flag) TYPE abap_bool
    REFERENCE(ct_data) TYPE zfitt_data
```

## 异常处理模式

### 模式1：RAISE 异常
```abap
IF sy-subrc <> 0.
  RAISE material_not_found.
ENDIF.
```

### 模式2：BAPIRET2 返回（优先走消息类）
```abap
DATA: ls_return TYPE bapiret2.

MESSAGE e001(zmm) WITH iv_matnr INTO DATA(lv_msg).

ls_return = VALUE #(
  type       = 'E'
  id         = 'ZMM'
  number     = '001'
  message    = lv_msg
  message_v1 = iv_matnr
).

APPEND ls_return TO et_return.
```

### 模式3：TRY-CATCH
```abap
TRY.
    DATA(lo_helper) = NEW zcl_mm_material_helper( ).
    lo_helper->validate( iv_matnr ).
    lo_helper->process( iv_matnr ).

  CATCH zcx_mm_material_error INTO DATA(lx_err).
    es_return = VALUE #( type = 'E' message = lx_err->get_text( ) ).
    RAISE material_not_found.
ENDTRY.
```

## 调用方式

```abap
CALL FUNCTION 'Z_MM_FM_GET_MATERIAL'
  EXPORTING
    iv_matnr           = lv_matnr
  IMPORTING
    es_mara            = ls_mara
  EXCEPTIONS
    material_not_found = 1
    invalid_input      = 2
    OTHERS             = 3.

CASE sy-subrc.
  WHEN 1. MESSAGE e001(zmm) WITH lv_msg1.
  WHEN 2. MESSAGE e002(zmm) WITH lv_msg2.
  WHEN 3. MESSAGE e003(zmm) WITH lv_msg3.
ENDCASE.
```

## 常用 BAPI 参考

> PP 模块（BOM、工艺路线、生产版本、生产/计划订单、报工、MRP、工程变更、重复制造）以及 PP 场景常用的货物移动 / 批次接口，见技能 `sap-pp-bapi`，本节不展开。下方仍保留 `BAPI_GOODSMVT_CREATE` 作为通用过账入口，详细约束与查询 / 冲销的标准名称以 `sap-pp-bapi` 为准。
> 事务控制（`BAPI_TRANSACTION_COMMIT` / `BAPI_TRANSACTION_ROLLBACK`）与 `BAPIRET2` 返回模式以本节及上方「异常处理模式」为准；`sap-pp-bapi` 只引用、不重复本章。

### 数据读取
| 函数 | 用途 |
|------|------|
| BAPI_MATERIAL_GET_DETAIL | 读取物料主数据 |
| BAPI_CUSTOMER_GETDETAIL | 读取客户主数据 |
| BAPI_SALESORDER_GETDETAIL | 读取销售订单 |
| ME_READ_INFORECORD | 读取采购信息记录 |

### 数据创建
| 函数 | 用途 |
|------|------|
| BAPI_MATERIAL_SAVEDATA | 创建/修改物料 |
| BAPI_SALESORDER_CREATEFROMDAT2 | 创建销售订单 |
| BAPI_PO_CREATE1 | 创建采购订单 |
| BAPI_GOODSMVT_CREATE | 物料移动过账 |

### 事务控制
| 函数 | 用途 |
|------|------|
| BAPI_TRANSACTION_COMMIT | 提交事务 |
| BAPI_TRANSACTION_ROLLBACK | 回滚事务 |

## 函数模块测试（ABAP Unit）

```abap
CLASS ltc_material DEFINITION FOR TESTING
  RISK LEVEL HARMLESS
  DURATION SHORT.

  PRIVATE SECTION.
    DATA: mo_cut TYPE REF TO zcl_mm_material_helper.

    METHODS: setup,
             test_validate FOR TESTING,
             test_process FOR TESTING.

ENDCLASS.

CLASS ltc_material IMPLEMENTATION.
  METHOD setup.
    mo_cut = NEW #( ).
  ENDMETHOD.

  METHOD test_validate.
    DATA(lv_result) = mo_cut->validate( '000000000000001234' ).
    cl_abap_unit_assert=>assert_true( lv_result ).
  ENDMETHOD.

  METHOD test_process.
    DATA(lv_result) = mo_cut->process( '000000000000001234' ).
    cl_abap_unit_assert=>assert_not_initial( lv_result ).
  ENDMETHOD.
ENDCLASS.
```

## 函数组设计规范

1. **一个函数组一个业务领域**：`ZMMG001`（物料）、`ZSDG001`（销售）、`ZFIG001`（财务）。
2. **函数命名**：`Z<模块>_FM_<动词>_<描述>`（如 `ZMM_FM_GET_MATERIAL`、`ZSD_FM_CREATE_ORDER`）。
3. **避免函数间共享全局数据**：除非必要，使用参数传递；高频公共函数组变更注意控制传输影响面（参考 `abap-transport-check`）。
4. **每个函数只做一件事**：单一职责原则。
