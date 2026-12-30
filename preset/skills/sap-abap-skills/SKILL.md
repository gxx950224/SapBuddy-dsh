---
name: sap-abap-skills
description: >-
  SAP ABAP 通用语法与版本兼容参考手册（7.40 SP08+ / 7.5x / ABAP Cloud）：
  内表、ABAP SQL、构造表达式、OO、RAP/EML、CDS、字符串、动态编程、RTTI/RTTC、异常与单元测试。
  触发场景：编写或排查 ABAP 代码时，需要查询特定语法细节、版本兼容性（如 7.40 vs 7.50+）或查阅本地 references/ 专题文档。
  DO NOT USE FOR：项目命名与安全写入红线 → dev-write；完整报表/函数/类骨架 → abap-templates；
  风格与重构评审 → clean-abap / abap-code-review；PP 标准 BAPI 选型 → sap-pp-bapi。
abap_release: "7.40 SP08+ / 7.50+ / ABAP Cloud"
disable: false
---

# SAP ABAP 语法与版本参考（sap-abap-skills）

> **与项目规范的关系**：本技能为通用 ABAP 语法知识库（源自 SAP 官方文档），用于语法查询与版本兼容确认。
> 命名规则、编码规范与开发流程一律以 `dev-write` 技能为唯一权威——**冲突时以 `dev-write` 优先**。
> 本技能示例中出现的 `SELECT *` 等写法仅为语法演示，实际项目中禁止。
> **按需加载**：根据具体语法主题，只读取下方对应的 `references/*.md`，不要一次全读。

## 版本核心边界（速记）

- **7.40 SP08+ 通用安全基线**：`DATA(...)`、`VALUE`/`NEW`/`CONV`/`COND`/`SWITCH`/`REDUCE`/`FILTER`/`CORRESPONDING`、`itab[...]`、`line_exists()`、字符串模板、`@` 宿主变量、逗号分隔 `SELECT`、`LOOP AT ... GROUP BY`。
- **7.50+ 特性（7.40 系统禁用）**：`FINAL(...)`、`@( expr )` 宿主表达式、`SELECT ... UNION`、`IS INSTANCE OF` / `CASE TYPE OF`、`int8`、`TEST-SEAM`、`WITH` CTE（7.51+）、`FROM @itab`（7.52+）、`utclong`（7.54+）。
- 完整 7.40~7.54 兼容矩阵、7.40 替代写法、常见运行异常与性能要点见 [references/quick-reference.md](references/quick-reference.md)。

## 资源地图（按需加载 `references/`）

| 主题 | 参考文件 |
| :--- | :--- |
| **版本兼容表 / 7.40 替代 / 异常目录 / 性能要点** | [references/quick-reference.md](references/quick-reference.md) |
| **SapBuddy 内置 SAP 工具调用手册** | [references/tool-guide.md](references/tool-guide.md) |
| **全量参考索引** | [references/skill-reference-guide.md](references/skill-reference-guide.md) |
| **内表与分组** | [references/internal-tables.md](references/internal-tables.md) / [references/table-grouping.md](references/table-grouping.md) |
| **ABAP SQL / WHERE / 层级查询** | [references/abap-sql.md](references/abap-sql.md) / [references/where-conditions.md](references/where-conditions.md) / [references/sql-hierarchies.md](references/sql-hierarchies.md) |
| **构造表达式 / 内置函数 / 字符串 / 日期时间 / 数值 / 位字节** | [references/constructor-expressions.md](references/constructor-expressions.md) / [references/builtin-functions.md](references/builtin-functions.md) / [references/string-processing.md](references/string-processing.md) / [references/date-time.md](references/date-time.md) / [references/numeric-operations.md](references/numeric-operations.md) / [references/bits-bytes.md](references/bits-bytes.md) |
| **面向对象 / 设计模式 / 异常处理 / 程序流** | [references/object-orientation.md](references/object-orientation.md) / [references/design-patterns.md](references/design-patterns.md) / [references/exceptions.md](references/exceptions.md) / [references/program-flow.md](references/program-flow.md) |
| **动态编程 / RTTI & RTTC / DDIC / XML & JSON** | [references/dynamic-programming.md](references/dynamic-programming.md) / [references/abap-dictionary.md](references/abap-dictionary.md) / [references/xml-json.md](references/xml-json.md) |
| **CDS / RAP & EML / AMDP / ABAP Cloud & 释放 API** | [references/cds-views.md](references/cds-views.md) / [references/rap-eml.md](references/rap-eml.md) / [references/amdp.md](references/amdp.md) / [references/cloud-development.md](references/cloud-development.md) / [references/released-classes.md](references/released-classes.md) |
| **权限 / SAP LUW / 性能 / 单元测试** | [references/authorization.md](references/authorization.md) / [references/sap-luw.md](references/sap-luw.md) / [references/performance.md](references/performance.md) / [references/unit-testing.md](references/unit-testing.md) |
