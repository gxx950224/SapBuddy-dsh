/**
 * ABAP ADT 调试工具与隔离审批门禁单测：
 * - debugHelper（Passport 构造、XML 解析、通用驱动编码/定位、源码合规）
 * - abap_debug_run（PROG/P 直跑、CLAS classrun、通用动态 SUBMIT 驱动、02 权限降级、pause 移交）
 * - abap_debug_session / abap_debug_control（断点、attach/detach、单步、变量、内表、改变量、终止）
 * - 隔离调试审批门禁（全系统免 readOnly/T000/命名空间、按会话+连接 ID 审批、不与代码写授权串权）
 */
import { test, beforeEach, afterEach } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const {
  newDebugIds,
  debuggeePassport,
  parseDebuggeeXml,
  encodeRunnerPayload,
  encodeFuncRunnerPayload,
  findInjectBreakpointLine,
  findAfterCallBreakpointLine,
  runnerSupportsFunc,
  normalizeDebugVariables,
  GENERIC_RUNNER_ABAP_SOURCE,
  GENERIC_RUNNER_DEFAULT_NAME,
} = require("../dist/sap-tools/tools/debugHelper.js")
const {
  debugRunTool,
  debugSessionTool,
  debugControlTool,
  __resetDebugStatesForTest,
} = require("../dist/sap-tools/tools/debug.js")
const {
  __setClientFactoryForTest,
  resetClients,
} = require("../dist/sap-tools/adtManager.js")
const { __setConfigForTest } = require("../dist/sap-tools/config.js")
const {
  isWriteTool,
  isDebugTool,
  isWriteApproved,
  clearWriteApproval,
  isDebugApproved,
  clearDebugApprovals,
  scanCodeViolations,
} = require("../dist/sap-tools/register.js")
const { decideDebugApproval, installWriteGate } = require("../dist/sap-tools/gate.js")

const TEST_CONFIG = {
  connections: [
    {
      id: "dev",
      active: true,
      url: "https://sap-dev.example.com:44300",
      client: "200",
      username: "DEVUSER",
      password: "secret",
      language: "EN",
    },
    {
      id: "prd",
      url: "https://sap-prd.example.com:44300",
      client: "800",
      username: "PRDUSER",
      password: "secret",
      language: "EN",
    },
  ],
  security: { readOnly: true },
}

const SAMPLE_DEBUGGEE_XML = `<?xml version="1.0" encoding="utf-8"?>
<asx:abap xmlns:asx="http://www.sap.com/abapxml" version="1.0">
  <asx:values>
    <DATA>
      <STPDA_DEBUGGEE>
        <DEBUGGEE_ID>DG-123456</DEBUGGEE_ID>
        <DEBUGGEE_USER>DEVUSER</DEBUGGEE_USER>
        <PRG_CURR>ZDEMO_RPT</PRG_CURR>
        <INCL_CURR>ZDEMO_RPT</INCL_CURR>
        <LINE_CURR>42</LINE_CURR>
        <SYSID>S4D</SYSID>
        <CLIENT>200</CLIENT>
        <IS_SAME_SERVER>true</IS_SAME_SERVER>
        <CAN_ADT_CROSS_SERVER>true</CAN_ADT_CROSS_SERVER>
      </STPDA_DEBUGGEE>
    </DATA>
  </asx:values>
</asx:abap>`

function makeMockClient(opts = {}) {
  const calls = opts.calls ?? []
  const client = {
    username: opts.username ?? "DEVUSER",
    stateful: "stateless",
    async login() { calls.push(["login"]) },
    async logout() { calls.push(["logout"]) },
    async dropSession() { calls.push(["dropSession"]) },
    async searchObject(pattern, type) {
      calls.push(["searchObject", pattern, type])
      if (opts.missingObjects?.includes(pattern)) return []
      if (pattern === "ZCL_DEMO") {
        return [{ "adtcore:name": "ZCL_DEMO", "adtcore:type": "CLAS/OC", "adtcore:uri": "/sap/bc/adt/oo/classes/zcl_demo" }]
      }
      if (pattern === "Z_DEMO_FM" && type !== "FUGR/FF") return []
      if (pattern === "ZCRMG001" && type === "FUGR") {
        return [{ "adtcore:name": "ZCRMG001", "adtcore:type": "FUGR/F", "adtcore:uri": "/sap/bc/adt/functions/groups/zcrmg001" }]
      }
      return [{ "adtcore:name": pattern, "adtcore:type": "PROG/P", "adtcore:uri": `/sap/bc/adt/programs/programs/${pattern.toLowerCase()}` }]
    },
    async runQuery(sql) {
      if (sql.includes("TFDIR") && sql.includes("Z_DEMO_FM")) {
        return { values: [{ PNAME: "SAPLZCRMG001" }] }
      }
      return { values: [] }
    },
    async objectStructure(uri) {
      return { links: [{ rel: "http://www.sap.com/adt/relations/source", href: `${uri}/source/main` }] }
    },
    async getObjectSource(uri) {
      calls.push(["getObjectSource", uri])
      if (uri.includes(GENERIC_RUNNER_DEFAULT_NAME.toLowerCase())) {
        return opts.runnerSource ?? GENERIC_RUNNER_ABAP_SOURCE
      }
      return "REPORT zdemo_rpt.\nWRITE 'OK'.\n"
    },
    async debuggerSetBreakpoints(mode, tid, ideId, cid, bps) {
      calls.push(["debuggerSetBreakpoints", mode, bps.length])
      if (opts.rejectAllBreakpoints) {
        return bps.map((_, i) => ({ kind: "line", clientId: cid, errorMessage: `REJ line #${i + 1}` }))
      }
      return bps.map((b, i) => ({
        id: `BP-${i + 1}`,
        kind: "line",
        clientId: cid,
        uri: typeof b === "string" ? { uri: b } : b.uri,
      }))
    },
    async debuggerDeleteBreakpoints(bp) {
      calls.push(["debuggerDeleteBreakpoints", bp.id])
    },
    async debuggerDeleteListener(mode, tid) {
      calls.push(["debuggerDeleteListener", mode, tid])
    },
    async debuggerAttach(mode, dgId) {
      calls.push(["debuggerAttach", mode, dgId])
      return { debugSessionId: "S1", reachedBreakpoints: [] }
    },
    async debuggerStackTrace() {
      return {
        serverName: "s4d_host",
        isRfc: false,
        isSameSystem: true,
        stack: [
          {
            stackPosition: 1,
            stackType: "ABAP",
            programName: "ZDEMO_RPT",
            includeName: "ZDEMO_RPT",
            line: 42,
            eventType: "EVENT",
            eventName: "START-OF-SELECTION",
            systemProgram: false,
          },
        ],
      }
    },
    async debuggerChildVariables(parents) {
      calls.push(["debuggerChildVariables", parents])
      if (!parents) {
        return { hierarchies: [], variables: [{ ID: "LV_TOTAL", NAME: "LV_TOTAL", VALUE: "99" }] }
      }
      if (parents[0] === "@GLOBALS") {
        return { hierarchies: [], variables: [{ ID: "GV_FLAG", NAME: "GV_FLAG", VALUE: "X" }] }
      }
      const hierarchies = []
      const variables = []
      for (const p of parents) {
        if (p === "GT_OUT[1]") {
          hierarchies.push(
            { PARENT_ID: "GT_OUT[1]", CHILD_ID: "GT_OUT[1]-MATNR", CHILD_NAME: "MATNR" },
            { PARENT_ID: "GT_OUT[1]", CHILD_ID: "GT_OUT[1]-MENGE", CHILD_NAME: "MENGE" }
          )
          variables.push(
            { ID: "GT_OUT[1]-MATNR", NAME: "GT_OUT[1]-MATNR", VALUE: "MAT-001" },
            { ID: "GT_OUT[1]-MENGE", NAME: "GT_OUT[1]-MENGE", VALUE: "12.5" }
          )
        } else if (p === "GT_OUT[2]") {
          hierarchies.push(
            { PARENT_ID: "GT_OUT[2]", CHILD_ID: "GT_OUT[2]-MATNR", CHILD_NAME: "MATNR" },
            { PARENT_ID: "GT_OUT[2]", CHILD_ID: "GT_OUT[2]-MENGE", CHILD_NAME: "MENGE" }
          )
          variables.push(
            { ID: "GT_OUT[2]-MATNR", NAME: "GT_OUT[2]-MATNR", VALUE: "MAT-002" },
            { ID: "GT_OUT[2]-MENGE", NAME: "GT_OUT[2]-MENGE", VALUE: "8" }
          )
        } else if (p === "S_VKORG[1]") {
          variables.push(
            { ID: "S_VKORG[1]-SIGN", NAME: "S_VKORG[1]-SIGN", VALUE: "I" },
            { ID: "S_VKORG[1]-LOW", NAME: "S_VKORG[1]-LOW", VALUE: "1140" }
          )
        }
      }
      return { hierarchies, variables }
    },
    async debuggerVariables(ids) {
      calls.push(["debuggerVariables", ids])
      return ids.map((id) => {
        if (id === "GT_OUT") return { ID: "GT_OUT", NAME: "GT_OUT", TABLE_LINES: opts.gtOutRows ?? 1 }
        if (id === "S_VKORG[]") return { ID: "S_VKORG[]", NAME: "S_VKORG[]", TABLE_LINES: 1 }
        if (id === "LT_FLAT") return { ID: "LT_FLAT", NAME: "LT_FLAT", TABLE_LINES: 1 }
        if (id === "LT_FLAT[1]") return { ID: "LT_FLAT[1]", NAME: "LT_FLAT[1]", VALUE: "ROW_TEXT" }
        if (id === "P_GBBS") return { ID: "P_GBBS", NAME: "P_GBBS", VALUE: "" }
        if (id === "P_YGB") return { ID: "P_YGB", NAME: "P_YGB", VALUE: "X" }
        return { ID: id, NAME: id, VALUE: "42" }
      })
    },
    async debuggerSetVariableValue(name, value) {
      calls.push(["debuggerSetVariableValue", name, value])
      if (opts.denySetVariable) {
        const err = new Error("Not authorized to change variable (S_DEVELOP DEBUG 02)")
        err.status = 403
        throw err
      }
      return value
    },
    async debuggerStep(method) {
      calls.push(["debuggerStep", method])
      if (opts.endOnContinue && method === "stepContinue") {
        const err = new Error("Debuggee ended")
        err.properties = { "com.sap.adt.communicationFramework.subType": "debuggeeEnded" }
        throw err
      }
      return { isDebuggeeChanged: false }
    },
    httpClient: {
      async request(url, cfg = {}) {
        calls.push(["http", cfg.method || "GET", url, cfg.headers?.["SAP-PASSPORT"] ? "HAS_PASSPORT" : ""])
        if (url === "/sap/bc/adt/debugger/listeners") {
          if (opts.listenerDelayMs) {
            await new Promise((r) => setTimeout(r, opts.listenerDelayMs))
          }
          return { status: 200, body: SAMPLE_DEBUGGEE_XML }
        }
        if (url.includes("method=terminateDebuggee")) {
          const err = new Error("AdiFailed")
          err.status = 500
          err.properties = { "com.sap.adt.communicationFramework.subType": "terminateDebuggee" }
          throw err
        }
        if (url.startsWith("/sap/bc/adt/programs/programrun/") || url.startsWith("/sap/bc/adt/oo/classrun/")) {
          return { status: 200, body: "RUN_OK" }
        }
        return { status: 200, body: "" }
      },
    },
  }
  return client
}

beforeEach(() => {
  __setConfigForTest(TEST_CONFIG)
  resetClients()
  __resetDebugStatesForTest()
  clearWriteApproval()
  clearDebugApprovals()
})

afterEach(() => {
  __setClientFactoryForTest(null)
  __setConfigForTest(null)
  resetClients()
  __resetDebugStatesForTest()
  clearWriteApproval()
  clearDebugApprovals()
})

test("debugHelper: Passport 长度与 terminalId/ideId 偏移精确对齐", () => {
  const ids = newDebugIds()
  assert.match(ids.terminalId, /^[0-9A-F]{32}$/)
  assert.match(ids.ideId, /^[0-9A-F]{32}$/)
  const hex = debuggeePassport(ids)
  assert.equal(hex.length, 288 * 2)
  const buf = Buffer.from(hex, "hex")
  assert.equal(buf.subarray(245, 261).toString("hex").toUpperCase(), ids.terminalId)
  assert.equal(buf.subarray(268, 284).toString("hex").toUpperCase(), ids.ideId)
})

test("debugHelper: parseDebuggeeXml 与 normalizeDebugVariables", () => {
  const dg = parseDebuggeeXml(SAMPLE_DEBUGGEE_XML)
  assert.equal(dg?.DEBUGGEE_ID, "DG-123456")
  assert.equal(dg?.LINE_CURR, 42)
  assert.equal(dg?.IS_SAME_SERVER, true)
  assert.equal(parseDebuggeeXml("<empty/>"), null)

  assert.equal(normalizeDebugVariables([{ ID: "A" }]).length, 1)
  assert.equal(normalizeDebugVariables({ variables: [{ ID: "B" }] }).length, 1)
})

test("debugHelper: 通用驱动源码无规则违规且可精确定位注入断点行与编码转义", () => {
  assert.deepEqual(scanCodeViolations(GENERIC_RUNNER_ABAP_SOURCE), [])
  const injectLine = findInjectBreakpointLine(GENERIC_RUNNER_ABAP_SOURCE)
  assert.ok(injectLine > 10)
  const lines = GENERIC_RUNNER_ABAP_SOURCE.split(/\r?\n/)
  assert.match(lines[injectLine - 1], /IF lv_payload IS INITIAL/i)

  const payload = encodeRunnerPayload({
    program: "zfpi_pp0002f",
    variant: "zvar1",
    selectionParams: [
      { name: "p_werks", value: "2180" },
      { name: "s_note", kind: "S", sign: "I", option: "CP", low: "A|B:C%D" },
    ],
  })
  assert.equal(
    payload,
    "PROG::ZFPI_PP0002F||VAR::ZVAR1||SEL::P_WERKS::P::I::EQ::2180::||SEL::S_NOTE::S::I::CP::A%7CB%3AC%25D::"
  )
})

test("abap_debug_run: PROG/P 全自动调试（默认 terminate、抓变量/结构内表/扁平内表）", async () => {
  const calls = []
  __setClientFactoryForTest(() => makeMockClient({ calls }))

  const raw = await debugRunTool.execute({
    programName: "ZDEMO_RPT",
    breakpoints: [{ line: 42 }],
    variables: ["LV_TOTAL"],
    tables: ["GT_OUT", "LT_FLAT"],
    connectionId: "dev",
  })
  const res = JSON.parse(raw)
  assert.equal(res.status, "stopped")
  assert.equal(res.terminated, true)
  assert.equal(res.variables.GV_FLAG, "X")
  assert.equal(res.variables.LV_TOTAL, "42")
  assert.deepEqual(res.tables.GT_OUT.rows, [{ MATNR: "MAT-001", MENGE: "12.5" }])
  assert.deepEqual(res.tables.LT_FLAT.rows, [{ value: "ROW_TEXT" }])
  assert.ok(calls.some((c) => c[0] === "http" && c[2] === "/sap/bc/adt/programs/programrun/ZDEMO_RPT" && c[3] === "HAS_PASSPORT"))
})

test("abap_debug_run: 支持 CLAS（classrun）携带 SAP-PASSPORT", async () => {
  const calls = []
  __setClientFactoryForTest(() => makeMockClient({ calls }))

  const raw = await debugRunTool.execute({
    programName: "ZCL_DEMO",
    objectType: "CLAS/OC",
    breakpoints: [{ line: 15 }],
    connectionId: "dev",
  })
  const res = JSON.parse(raw)
  assert.equal(res.status, "stopped")
  assert.equal(res.entryType, "CLAS")
  assert.ok(calls.some((c) => c[0] === "http" && c[2] === "/sap/bc/adt/oo/classrun/ZCL_DEMO" && c[3] === "HAS_PASSPORT"))
})

test("abap_debug_run: 通用动态 SUBMIT 驱动成功注入 LV_PAYLOAD 并跑到目标断点", async () => {
  const calls = []
  __setClientFactoryForTest(() => makeMockClient({ calls }))

  const raw = await debugRunTool.execute({
    programName: "ZFPI_PP0002F",
    selectionParams: [{ name: "P_WERKS", value: "2180" }],
    breakpoints: [{ line: 402 }],
    tables: ["GT_OUT"],
    connectionId: "dev",
  })
  const res = JSON.parse(raw)
  assert.equal(res.status, "stopped")
  assert.equal(res.runnerProgram, GENERIC_RUNNER_DEFAULT_NAME)
  assert.equal(res.runnerInjected, true)
  assert.equal(res.terminated, true)
  assert.ok(
    calls.some(
      (c) => c[0] === "debuggerSetVariableValue" && c[1] === "LV_PAYLOAD" && String(c[2]).includes("PROG::ZFPI_PP0002F")
    )
  )
  assert.ok(calls.some((c) => c[0] === "debuggerStep" && c[1] === "stepContinue"))
})

test("abap_debug_run: 通用驱动未部署时返回 runner_not_found 与标准 ABAP 源码", async () => {
  __setClientFactoryForTest(() => makeMockClient({ missingObjects: [GENERIC_RUNNER_DEFAULT_NAME] }))

  const raw = await debugRunTool.execute({
    programName: "ZFPI_PP0002F",
    selectionParams: [{ name: "P_WERKS", value: "2180" }],
    breakpoints: [{ line: 402 }],
    connectionId: "dev",
  })
  const res = JSON.parse(raw)
  assert.equal(res.status, "runner_not_found")
  assert.match(res.abapSource, /REPORT zdbg_sapbuddy_runner/i)
})

test("abap_debug_run: 账号无 S_DEVELOP DEBUG 02 权限时安全终止并返回明确降级指引", async () => {
  __setClientFactoryForTest(() => makeMockClient({ denySetVariable: true }))

  const raw = await debugRunTool.execute({
    programName: "ZFPI_PP0002F",
    selectionParams: [{ name: "P_WERKS", value: "2180" }],
    breakpoints: [{ line: 402 }],
    connectionId: "dev",
  })
  const res = JSON.parse(raw)
  assert.equal(res.status, "runner_inject_failed")
  assert.equal(res.permissionDenied, true)
  assert.match(res.fallback, /ZDBG_SAPBUDDY_RUN/)
})

test("abap_debug_run(afterStop=pause) 移交 abap_debug_control 与 abap_debug_session 完整交互流", async () => {
  const calls = []
  __setClientFactoryForTest(() => makeMockClient({ calls }))

  const runRes = JSON.parse(
    await debugRunTool.execute({
      programName: "ZDEMO_RPT",
      breakpoints: [{ line: 42 }],
      afterStop: "pause",
      connectionId: "dev",
    })
  )
  assert.equal(runRes.status, "paused")
  assert.equal(runRes.paused, true)

  const st = JSON.parse(await debugSessionTool.execute({ action: "status", connectionId: "dev" }))
  assert.equal(st.status, "attached")

  const step = JSON.parse(await debugControlTool.execute({ action: "step", stepType: "stepOver", connectionId: "dev" }))
  assert.equal(step.status, "stepped")

  const tbl = JSON.parse(await debugControlTool.execute({ action: "table", tableName: "GT_OUT", connectionId: "dev" }))
  assert.equal(tbl.returned, 1)

  const setV = JSON.parse(
    await debugControlTool.execute({ action: "set_variable", variableName: "LV_X", value: "1", connectionId: "dev" })
  )
  assert.equal(setV.status, "updated")

  const det = JSON.parse(await debugSessionTool.execute({ action: "detach", connectionId: "dev" }))
  assert.equal(det.status, "detached")
})

test("abap_debug_control(snapshot): 单次调用批量读取多变量 + 多内表（含 S_VKORG[] 与多行批读）", async () => {
  const calls = []
  __setClientFactoryForTest(() => makeMockClient({ calls, gtOutRows: 2 }))

  await debugRunTool.execute({
    programName: "ZDEMO_RPT",
    breakpoints: [{ line: 42 }],
    afterStop: "pause",
    connectionId: "dev",
  })
  calls.length = 0

  const snap = JSON.parse(
    await debugControlTool.execute({
      action: "snapshot",
      variableNames: ["P_GBBS", "P_YGB", "LV_TOTAL"],
      tableNames: ["S_VKORG[]", "GT_OUT"],
      maxRows: 10,
      connectionId: "dev",
    })
  )
  assert.equal(snap.stack.length, 1)
  assert.equal(snap.variables.P_GBBS, "")
  assert.equal(snap.variables.P_YGB, "X")
  assert.equal(snap.variables.LV_TOTAL, "42")
  assert.deepEqual(snap.tables["S_VKORG[]"].rows, [{ SIGN: "I", LOW: "1140" }])
  assert.equal(snap.tables.GT_OUT.rows.length, 2)
  assert.equal(snap.tables.GT_OUT.rows[1].MATNR, "MAT-002")

  // GT_OUT 的 2 行应合并为 1 次 debuggerChildVariables(["GT_OUT[1]", "GT_OUT[2]"]) 请求
  assert.ok(
    calls.some(
      (c) => c[0] === "debuggerChildVariables" && Array.isArray(c[1]) && c[1].length === 2 && c[1][0] === "GT_OUT[1]" && c[1][1] === "GT_OUT[2]"
    )
  )

  await debugSessionTool.execute({ action: "detach", connectionId: "dev" })
})

test("abap_debug_run: 函数模块 FUGR/FF 经二合一通用驱动 v2 自动注入深层 JSON 入参并调试", async () => {
  assert.equal(runnerSupportsFunc(GENERIC_RUNNER_ABAP_SOURCE), true)
  assert.ok(findAfterCallBreakpointLine(GENERIC_RUNNER_ABAP_SOURCE) > 60)
  const payload = encodeFuncRunnerPayload("z_demo_fm", {
    iv_flag: "X",
    is_data: { BODY: { VKORG: "1000" } },
  })
  assert.match(payload, /^FUNC::Z_DEMO_FM\|\|FVAL::IV_FLAG::X\|\|FJSON::IS_DATA::/)

  const calls = []
  __setClientFactoryForTest(() => makeMockClient({ calls }))
  const res = JSON.parse(
    await debugRunTool.execute({
      programName: "Z_DEMO_FM",
      objectType: "FUGR/FF",
      funcParams: { IS_DATA: { BODY: { VKORG: "1000" } } },
      breakpoints: [{ line: 80 }],
      connectionId: "dev",
    })
  )
  assert.equal(res.status, "stopped")
  assert.equal(res.entryType, "FUNC")
  assert.equal(res.runnerInjected, true)
  assert.ok(calls.some((c) => c[0] === "debuggerSetVariableValue" && c[1] === "LV_PAYLOAD" && String(c[2]).startsWith("FUNC::Z_DEMO_FM")))
})

test("abap_debug_run: 旧版 v1 驱动调函数模块时返回 runner_upgrade_required 与 v2 源码", async () => {
  __setClientFactoryForTest(() =>
    makeMockClient({
      runnerSource: "REPORT zdbg_sapbuddy_runner.\nSTART-OF-SELECTION.\n  \" @SAPBUDDY_INJECT\n  IF lv_payload IS INITIAL.\n    RETURN.\n  ENDIF.\n",
    })
  )
  const res = JSON.parse(
    await debugRunTool.execute({
      programName: "Z_DEMO_FM",
      objectType: "FUGR/FF",
      funcParams: { IS_DATA: {} },
      breakpoints: [{ line: 80 }],
      connectionId: "dev",
    })
  )
  assert.equal(res.status, "runner_upgrade_required")
  assert.match(res.abapSource, /frm_call_func/i)
})

test("abap_debug_session(start_listen): 后台非阻塞启动监听后立即返回，命中后自动 attach", async () => {
  __setClientFactoryForTest(() => makeMockClient({ listenerDelayMs: 600 }))

  // 1) 未监听时 status 明确返回 not_listening + 警告（先设断点建本地状态）
  await debugSessionTool.execute({
    action: "set_breakpoint",
    objectName: "ZDEMO_RPT",
    line: 42,
    debugUser: "RFC_USER",
    connectionId: "dev",
  })
  const st0 = JSON.parse(await debugSessionTool.execute({ action: "status", connectionId: "dev" }))
  assert.equal(st0.status, "not_listening")
  assert.equal(st0.listening, false)
  assert.match(st0.warning, /start_listen/)

  // 2) start_listen 在 ~400ms 内非阻塞返回 status=listening
  const started = JSON.parse(
    await debugSessionTool.execute({ action: "start_listen", debugUser: "RFC_USER", timeoutSeconds: 60, connectionId: "dev" })
  )
  assert.equal(started.status, "listening")
  assert.equal(started.listening, true)
  assert.equal(started.user, "RFC_USER")

  // 3) 模拟外部触发命中（600ms 后后台 listener 返回并自动 attach）
  await new Promise((r) => setTimeout(r, 350))
  const st1 = JSON.parse(await debugSessionTool.execute({ action: "status", connectionId: "dev" }))
  assert.equal(st1.status, "attached")
  assert.equal(st1.attached, true)
  assert.equal(st1.debuggee.DEBUGGEE_ID, "DG-123456")

  await debugSessionTool.execute({ action: "detach", connectionId: "dev" })
})

test("隔离审批门禁：调试全系统放开（免 readOnly/命名空间），按「会话+连接 ID」审批且绝不解锁代码写权限", async () => {
  assert.equal(isDebugTool("abap_debug_run"), true)
  assert.equal(isDebugTool("abap_debug_session"), true)
  assert.equal(isDebugTool("abap_debug_control"), true)
  assert.equal(isWriteTool("abap_debug_run"), false)

  // 纯决策：连接脏时 deny，未批时 ask，已批时 allow
  assert.equal(
    decideDebugApproval({ toolName: "abap_debug_run", connectionId: "prd", connectionDirty: true, sessionApproved: true }).kind,
    "deny"
  )
  assert.equal(
    decideDebugApproval({ toolName: "abap_debug_run", connectionId: "prd", connectionDirty: false, sessionApproved: false }).kind,
    "ask"
  )

  const handlers = {}
  const ctx = {
    get: (name) => (name === "tools" ? { guard: (fn) => { handlers.guard = fn; return () => {} } } : undefined),
    on: (name, fn) => { handlers[name] = fn; return () => {} },
  }
  installWriteGate(ctx, {
    isReadOnly: () => true,
    isConnectionDirty: () => false,
  })

  // 即使 readOnly=true 且目标是标准程序 RFITEMGL（非 Z/Y），guard 也必须放行调试工具
  assert.equal(handlers.guard({ name: "abap_debug_run", arguments: { programName: "RFITEMGL", connectionId: "dev" } }), undefined)

  // 1) dev 首次调用触发 ask
  const next = async () => ({ kind: "allow" })
  const askDev = await handlers["tools/pre-execute"](
    { name: "abap_debug_run", arguments: { programName: "RFITEMGL", connectionId: "dev" } },
    next
  )
  assert.equal(askDev.kind, "ask")

  // 2) Web 弹窗批准 dev 调试 → dev 后续免批，且代码写授权仍为 false（严格隔离！）
  await handlers["approval/request"](
    { toolName: "abap_debug_run", arguments: { connectionId: "dev" } },
    async () => "allowed-once"
  )
  assert.equal(isDebugApproved("dev"), true)
  assert.equal(isWriteApproved(), false, "批准调试绝不能解锁代码写授权")

  const allowDev2 = await handlers["tools/pre-execute"](
    { name: "abap_debug_control", arguments: { action: "step", connectionId: "dev" } },
    next
  )
  assert.equal(allowDev2.kind, "allow")

  // 3) 切换到 prd 连接 → 必须再确认一次！
  const askPrd = await handlers["tools/pre-execute"](
    { name: "abap_debug_session", arguments: { action: "attach", connectionId: "prd" } },
    next
  )
  assert.equal(askPrd.kind, "ask")

  // 4) CLI 确认词只批准挂起的 prd 调试，同样不解锁代码写授权
  handlers["agent/inbox/claimed"]({ message: { content: [{ type: "text", text: "确认" }] } })
  assert.equal(isDebugApproved("prd"), true)
  assert.equal(isWriteApproved(), false, "确认调试审批绝不能顺带打开代码写授权窗口")

  // 5) 拒绝词同时清空调试授权
  handlers["agent/inbox/claimed"]({ message: { content: [{ type: "text", text: "取消" }] } })
  assert.equal(isDebugApproved("dev"), false)
  assert.equal(isDebugApproved("prd"), false)
})

test("完全权限模式（danger-full-access）写与调试全免弹窗，但仍保留硬安全拦截", async () => {
  const handlers = {}
  const session = { id: "sess-full" }
  const agent = { session }
  const ctx = {
    get: (name) => {
      if (name === "permissionPresets") return { current: (s) => (s === session ? "danger-full-access" : "workspace-write") }
      if (name === "tools") return { guard: (fn) => { handlers.guard = fn; return () => {} } }
      return undefined
    },
    on: (name, fn) => { handlers[name] = fn; return () => {} },
  }
  installWriteGate(ctx, { isReadOnly: () => false, isConnectionDirty: () => false })

  const next = async () => ({ kind: "allow" })
  const wr = await handlers["tools/pre-execute"](
    { name: "replace_string_in_abap_object", arguments: { objectName: "ZPROG1" }, callId: "c1", agent },
    next
  )
  assert.equal(wr.kind, "allow", "完全权限下写工具不应弹窗")

  const dbg = await handlers["tools/pre-execute"](
    { name: "abap_debug_run", arguments: { programName: "ZPROG1", connectionId: "prd" }, callId: "c2", agent },
    next
  )
  assert.equal(dbg.kind, "allow", "完全权限下调试工具不应弹窗")

  // 硬安全规则（非 Z/Y 标准对象写拦截）仍不可被完全权限绕过
  assert.match(
    handlers.guard({ name: "replace_string_in_abap_object", arguments: { objectName: "RFITEMGL" }, agent }),
    /Z\*\/Y\*/
  )
})

test("普通模式：同一任务修改多个不同程序（含并发批次）只弹一次审批窗且无 arguments 也能正确关联", async () => {
  const handlers = {}
  const onOpts = {}
  const session = { id: "sess-multi" }
  const agent = { session }
  const ctx = {
    get: () => undefined,
    on: (name, fn, opts) => { handlers[name] = fn; onOpts[name] = opts; return () => {} },
  }
  installWriteGate(ctx, { isReadOnly: () => false, isConnectionDirty: () => false })
  assert.equal(onOpts["approval/request"]?.prepend, true, "approval/request 必须 prepend 抢在 Web UI 应答器之前")

  const nextAllow = async () => ({ kind: "allow" })
  // 模拟同一轮并发调用 3 个不同程序的写工具，全部先进入 pre-execute 返回 ask
  for (const [callId, obj] of [["w1", "ZPROG1"], ["w2", "ZPROG2"], ["w3", "ZPROG3"]]) {
    const r = await handlers["tools/pre-execute"](
      { name: "replace_string_in_abap_object", arguments: { objectName: obj }, callId, agent },
      nextAllow
    )
    assert.equal(r.kind, "ask")
  }

  // 3 个并发调用同时进入 approval/request（注意真实 DSH 不传 request.arguments）→ 弹窗应只触发 1 次！
  let popupCount = 0
  const uiPopup = async () => {
    popupCount++
    await new Promise((r) => setTimeout(r, 30))
    return "allowed-once"
  }
  const outcomes = await Promise.all([
    handlers["approval/request"]({ toolName: "replace_string_in_abap_object", callId: "w1", agent }, uiPopup),
    handlers["approval/request"]({ toolName: "replace_string_in_abap_object", callId: "w2", agent }, uiPopup),
    handlers["approval/request"]({ toolName: "replace_string_in_abap_object", callId: "w3", agent }, uiPopup),
  ])
  assert.deepEqual(outcomes, ["allowed-once", "allowed-once", "allowed-once"])
  assert.equal(popupCount, 1, "并发批次只应弹出 1 次审批窗")

  // 后续再改第 4 个程序 ZPROG4、激活 ZPROG4，pre-execute 直接放行不再弹窗
  const r4 = await handlers["tools/pre-execute"](
    { name: "abap_activate", arguments: { objectName: "ZPROG4" }, callId: "w4", agent },
    nextAllow
  )
  assert.equal(r4.kind, "allow", "同意一次后同任务内后续其他程序修改/激活不应再弹窗")
})
