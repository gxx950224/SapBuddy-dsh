---
name: abap-templates
description: >-
  ABAP 代码模板库（报表 Report、函数模块 Function Module、面向对象类 Class）：
  ALV（cl_salv_table / cl_gui_alv_grid / REUSE_ALV / 层次 ALV）、选择屏幕、JOIN/FAE/WITH 查询、
  导出导入、函数组与接口参数、异常处理与 BAPI 事务纪律、面向对象与 ABAP Unit 模板。
  触发场景：编写或修改 ABAP 报表/函数模块/类代码，需要可直接套用的完整代码骨架或 BAPI 事务控制模板时。
  DO NOT USE FOR：编码规范与安全写入红线 → dev-write；通用语法与版本查询 → sap-abap-skills；
  PP 领域标准 BAPI 目录 → sap-pp-bapi；代码风格深度审查 → clean-abap / abap-code-review。
disable: false
---

# ABAP 开发模板库（abap-templates）

> 命名规则、编码规范与写入红线一律以 `dev-write` 技能为唯一权威；本技能只提供可直接套用的代码骨架与 BAPI 事务纪律参考。
> **按需加载**：根据待开发对象类型，只读取下方对应的 1 个参考文件，不要一次全读。

## 资源地图（按需加载）

| 对象 / 场景 | 读取文件 | 包含内容 |
| :--- | :--- | :--- |
| **报表（Report）** | [references/report.md](references/report.md) | `cl_salv_table` / `cl_gui_alv_grid` / `REUSE_ALV` / 层次 ALV、选择屏幕与事件、JOIN / FAE / `WITH +DATA` 查询、CSV 导出与 Excel 上传、常见错误与事务码 |
| **函数模块（FM / 函数组）** | [references/function-module.md](references/function-module.md) | 函数组结构、完整 FM 模板、参数类型详解、RAISE / BAPIRET2 / TRY-CATCH 异常处理、常用 BAPI 与事务控制、ABAP Unit、函数组设计规范 |
| **类与接口（OO / Class）** | [references/class-oo.md](references/class-oo.md) | 完整类模板、接口解耦、异常类（`CX_STATIC_CHECK`）、工厂/单例、调用示例、ABAP Unit、Clean ABAP 设计要点 |

## 通用 BAPI 事务纪律（跨模块基准）

- **提交与回滚配对**：调用写类 BAPI 后必须检查返回表 `BAPIRET2` 中是否存在 `type CA 'EAX'`：
  - 无错误 → `CALL FUNCTION 'BAPI_TRANSACTION_COMMIT' EXPORTING wait = abap_true.`
  - 有错误 → `CALL FUNCTION 'BAPI_TRANSACTION_ROLLBACK'.`（禁止在循环内对部分成功单据盲目提交导致半边数据）。
- **BAPIRET2 错误文案**：优先通过消息类 `MESSAGE e001(zxxx) WITH ... INTO DATA(lv_msg)` 装配 `type / id / number / message / message_v1..v4`，便于维护与翻译。
- **PP 领域标准接口**：BOM、工艺路线、生产版本、生产/计划订单、报工、MRP、工程变更、重复制造以及 PP 常用货物移动/批次 BAPI，详见 `sap-pp-bapi` 技能（本技能不重复列举）。
