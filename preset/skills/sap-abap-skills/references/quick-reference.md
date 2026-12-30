# ABAP 版本兼容矩阵、常见模式与异常速查

> 从 `sap-abap-skills` 拆分出的按需速查手册。详细专题请查阅同目录其他 `references/*.md`。

## 版本兼容性（7.40 SP02 ~ 7.54）

| 功能 | 7.40 SP02 | 7.40 SP05 | 7.40 SP08 | 7.50 | 7.51 | 7.52 | 7.54 |
|---------|:---------:|:---------:|:---------:|:----:|:----:|:----:|:----:|
| 内联声明 `DATA(...)` | x | x | x | x | x | x | x |
| 构造运算符 (`VALUE`/`NEW`/`CONV`/`COND`/`SWITCH`/`REF`/`EXACT`/`CAST`) | x | x | x | x | x | x | x |
| 表表达式 `itab[...]` / `WITH EMPTY KEY` / `line_exists()` / `line_index()` | x | x | x | x | x | x | x |
| ABAP SQL `@` 宿主变量 / 逗号分隔列表 / SQL 表达式 | | x | x | x | x | x | x |
| `CORRESPONDING` / `FOR` 表推导 / `LET` / `RIGHT OUTER JOIN` | | x | x | x | x | x | x |
| `REDUCE` / `FILTER` / `BASE` / `LOOP AT ... GROUP BY` / `dbtab~*` | | | x | x | x | x | x |
| **`FINAL(...)`** / **宿主表达式 `@( expr )`** / **`SELECT UNION`** / **`IS INSTANCE OF`** / **`int8`** / **`TEST-SEAM`** | | | | x | x | x | x |
| **CTE `WITH`** / **`OFFSET`** / **枚举类型** | | | | | x | x | x |
| **内表作为数据源 `FROM @itab`** / **`WITH PRIVILEGED ACCESS`** | | | | | | x | x |
| **`utclong` 类型与函数** | | | | | | | x |

## 常见模式

### 安全表访问（避免 `CX_SY_ITAB_LINE_NOT_FOUND`）
```abap
DATA(ls_line) = VALUE #( lt_itab[ key = lv_val ] OPTIONAL ).
DATA(ls_def)  = VALUE #( lt_itab[ 1 ] DEFAULT VALUE #( ) ).

IF line_exists( lt_itab[ key = lv_val ] ).
  DATA(ls_hit) = lt_itab[ key = lv_val ].
ENDIF.
```

### FOR 迭代表达式
```abap
DATA(lt_filtered) = VALUE ty_t_itab(
  FOR ls_wa IN lt_source WHERE ( status = 'A' )
  ( ls_wa ) ).
```

### ABAP 7.40 兼容替代写法
```abap
" 1) 替代 FINAL (7.50+)：改用 DATA(...)
DATA(lv_const) = `constant`.

" 2) 替代宿主表达式 @( expr ) (7.50+)：先赋局部变量再 @lv_val
SELECT field1 FROM dbtab WHERE col = @lv_val INTO TABLE @DATA(lt_res).

" 3) 替代 SELECT UNION (7.50+)：两次 SELECT 后在 ABAP 合并
" 4) 替代 IS INSTANCE OF (7.50+)：TRY + CAST + CATCH cx_sy_move_cast_error
" 5) 替代 WITH CTE (7.51+)：改用子查询或临时内表
```

### ABAP Cloud 兼容要点
- 仅使用释放 API（如 `cl_system_uuid=>create_uuid_x16_static( )`、`xco_cp`）；输出走 `if_oo_adt_classrun`。
- 避免 `sy-datum` / `sy-uzeit` / `DESCRIBE TABLE` / `WRITE` / `MOVE...TO`。

## 常见运行异常速查

| 异常 | 典型原因 | 预防方案 |
| :--- | :--- | :--- |
| `CX_SY_ITAB_LINE_NOT_FOUND` | 表表达式访问不存在的行 | 使用 `OPTIONAL` / `DEFAULT` 或先检 `line_exists( )` |
| `CX_SY_ZERODIVIDE` | 除以零 | 运算前校验分母非零 |
| `CX_SY_RANGE_OUT_OF_BOUNDS` | 子串偏移/长度越界 | 访问前用 `strlen( )` 校验边界 |
| `CX_SY_CONVERSION_NO_NUMBER` | 非法数字字符串转数值 | 转换前正则/格式校验并 `TRY/CATCH` |
| `CX_SY_REF_IS_INITIAL` | 解引用空引用 | 解引用前检查 `IS BOUND` |

## 性能速记
1. 高频键值查找优先 `SORTED` / `HASHED` 表或辅助键。
2. 循环修改优先 `ASSIGNING FIELD-SYMBOL(<ls_row>)` 减少拷贝。
3. 大结果集使用 `PACKAGE SIZE`；禁止循环内 `SELECT`（改 `JOIN` / `FOR ALL ENTRIES`）。
4. `DELETE ADJACENT DUPLICATES` 前确认已按比较字段排序。

## 官方源文档
- SAP 官方 ABAP 文档：https://help.sap.com/doc/abapdocu_latest_index_htm/latest/en-US/index.htm
- SAP ABAP Cheat Sheets：https://github.com/SAP-samples/abap-cheat-sheets
