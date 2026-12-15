/**
 * sapbuddy-dsh dist 层调试工具与隔离门禁回归测试
 */
import { test, beforeEach, afterEach } from "node:test"
import assert from "node:assert/strict"
import { tools } from "../dist/sap-tools/tools/index.js"
import {
  debugRunTool,
  debugSessionTool,
  debugControlTool,
  __resetDebugStatesForTest,
} from "../dist/sap-tools/tools/debug.js"
import { __setClientFactoryForTest, resetClients } from "../dist/sap-tools/adtManager.js"
import { __setConfigForTest } from "../dist/sap-tools/config.js"
import {
  isWriteTool,
  isDebugTool,
  isWriteApproved,
  clearWriteApproval,
  isDebugApproved,
  clearDebugApprovals,
} from "../dist/sap-tools/register.js"
import { decideDebugApproval, installWriteGate } from "../dist/sap-tools/gate.js"

const CFG = {
  connections: [
    { id: "dev", active: true, url: "https://dev.local:44300", client: "200", username: "DEVUSER", password: "pw", language: "EN" },
    { id: "prd", url: "https://prd.local:44300", client: "800", username: "PRDUSER", password: "pw", language: "EN" },
  ],
  security: { readOnly: true },
}

beforeEach(() => {
  __setConfigForTest(CFG)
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

test("sapbuddy-dsh dist 注册了 3 个调试工具且与写工具互斥", () => {
  const names = new Set(tools.map((t) => t.name))
  for (const n of ["abap_debug_run", "abap_debug_session", "abap_debug_control"]) {
    assert.ok(names.has(n), `缺少工具 ${n}`)
    assert.equal(isDebugTool(n), true)
    assert.equal(isWriteTool(n), false)
  }
})

test("sapbuddy-dsh dist 门禁按会话+连接隔离审批，不串权到写授权", async () => {
  assert.equal(
    decideDebugApproval({ toolName: "abap_debug_run", connectionId: "prd", connectionDirty: false, sessionApproved: false }).kind,
    "ask"
  )
  const handlers = {}
  const ctx = {
    get: (name) => (name === "tools" ? { guard: (fn) => { handlers.guard = fn; return () => {} } } : undefined),
    on: (name, fn) => { handlers[name] = fn; return () => {} },
  }
  installWriteGate(ctx, { isReadOnly: () => true, isConnectionDirty: () => false })
  assert.equal(handlers.guard({ name: "abap_debug_run", arguments: { programName: "RFITEMGL", connectionId: "prd" } }), undefined)

  const ask = await handlers["tools/pre-execute"](
    { name: "abap_debug_run", arguments: { programName: "RFITEMGL", connectionId: "prd" } },
    async () => ({ kind: "allow" })
  )
  assert.equal(ask.kind, "ask")

  await handlers["approval/request"](
    { toolName: "abap_debug_run", arguments: { connectionId: "prd" } },
    async () => "allowed-once"
  )
  assert.equal(isDebugApproved("prd"), true)
  assert.equal(isDebugApproved("dev"), false)
  assert.equal(isWriteApproved(), false)

  const allow = await handlers["tools/pre-execute"](
    { name: "abap_debug_control", arguments: { action: "stack", connectionId: "prd" } },
    async () => ({ kind: "allow" })
  )
  assert.equal(allow.kind, "allow")
})

test("sapbuddy-dsh dist 调试工具 status 与未挂载提示正常", async () => {
  const st = JSON.parse(await debugSessionTool.execute({ action: "status", connectionId: "dev" }))
  assert.equal(st.status, "no_session")

  const ctrl = await debugControlTool.execute({ action: "stack", connectionId: "dev" })
  assert.match(ctrl, /没有已挂载/)

  const badRun = await debugRunTool.execute({ programName: "", connectionId: "dev" })
  assert.match(badRun, /programName 不能为空/)
})
