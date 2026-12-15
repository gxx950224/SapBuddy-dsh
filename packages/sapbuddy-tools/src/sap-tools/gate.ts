/**
 * 写门禁（DSH 版）——替代 pi 版 installWriteGate
 *
 * 三层结构（单一决策源 decideWriteApproval，测试友好）：
 * 1. ctx.tools.guard()：同步单调硬规则（只读 / 连接变更 / 命名空间）——不可被绕过
 * 2. tools/pre-execute：写工具且授权窗口未开、非硬拒绝 → {kind:'ask'}（经 ctx.approval，
 *    Web GUI 原生审批浮层；无审批器时自动降级为拒绝，fail-closed）
 * 3. agent/inbox/claimed：用户消息确认词/拒绝词 → 授权窗口（headless/CLI 回退路径，
 *    与 pi 版 CONFIRM_RE/REJECT_RE 规则一致）
 *
 * 权威校验（开发客户端守卫 assertDevClient、硬编码中文/裸类型扫描、审计）保留在
 * 工具 execute 路径（index.ts），与 pi 版 registerSapTools 包装一致。
 */
import {
  isWriteTool,
  isWriteApproved,
  approveWriteSession,
  isDebugTool,
  isDebugApproved,
  approveDebugConnection,
  markPendingDebugApproval,
  resolveDebugConnectionKey,
  approvalWindowMs,
  setWriteApprovalWindow,
  handleUserMessage,
  isReadOnly,
  namespaceViolation,
} from "./register.js"
import { isConnectionDirty } from "./adtManager.js"
import { sapbuddyHome, sapbuddyPath } from "./sapbuddy-home.js"

/** 敏感配置文件清单（禁止 AI 读写；位置无关）。MCP 配置由 DSH 内置 dsh-mcp-client 管理（profile patch），不在本目录保护范围内。 */
const PROTECTED_CONFIG = ["connections.json", "auth.json", "settings.json", "models.json", "models-store.json"]
const READ_TOOLS = new Set(["read", "glob", "grep", "find", "ls"])
const WRITE_TOOLS = new Set(["write", "edit"])
/** 配置目录内允许 AI 触碰的子树 */
const ALLOWED_SUBTREES = ["output", "skills", "sessions", "prompts", "uploads"]

function norm(s: string): string {
  return String(s ?? "").toLowerCase().replace(/\\/g, "/")
}

/**
 * 配置目录保护（移植自 pi 版 installWriteGate 的敏感配置拦截）：
 * - bash 命令：涉及配置目录/敏感文件名的命令拦截（仅放行打开产物、读上传文件，且禁穿越/禁敏感文件名）
 * - 读工具（read/glob/grep/find/ls）：path 落在配置目录（output/skills/sessions/prompts/uploads 子树除外）拦截
 * - 写工具（write/edit）：敏感配置文件名任意位置拦截
 * 返回拒绝原因；undefined = 放行。
 */
export function configPathViolation(name: string, input: unknown): string | undefined {
  const o = (input ?? {}) as Record<string, unknown>
  const p = String(o.path ?? o.file ?? o.filePath ?? o.pattern ?? "")
  const lower = norm(p)
  const home = norm(sapbuddyHome()).replace(/\/+$/, "")
  const inHome = home.length > 0 && lower.includes(home)
  const refsProtected = PROTECTED_CONFIG.some((f) => lower.includes(f))

  if (name === "bash") {
    const cmd = norm(String(o.command ?? ""))
    if (!cmd.includes(home) && !PROTECTED_CONFIG.some((f) => cmd.includes(f))) return undefined
    // bash 的敏感文件名检查作用于 command（path 字段为空）
    const cmdRefsProtected = PROTECTED_CONFIG.some((f) => cmd.includes(f))
    // 白名单：打开产物（start/explorer/open + <home>/output/）或读上传文件（<home>/uploads/ 子树）
    const isOpenArtifact = /^(start|explorer|open)(\s|$)/.test(cmd) && cmd.includes(`${home}/output/`)
    let uploadsOnly = cmd.includes(home)
    if (uploadsOnly) {
      let idx = cmd.indexOf(home)
      while (idx >= 0) {
        const tail = cmd.slice(idx + home.length).replace(/^[/\\]+/, "")
        if (!/^uploads([/\\]|[\s;&|]|$)/.test(tail)) { uploadsOnly = false; break }
        idx = cmd.indexOf(home, idx + 1)
      }
    }
    const traversal = cmd.includes("..")
    const allowed = (isOpenArtifact || uploadsOnly) && !traversal && !cmdRefsProtected
    if (!allowed) {
      return `⛔ 命令行操作被安全拦截（涉及敏感配置）：${String(o.command ?? "").slice(0, 120)}\n安全配置（连接凭据 / API 密钥 / 模型配置）仅限你本人手动查看配置目录。`
    }
    return undefined
  }

  // 目录级拦截：path 落在配置目录（白名单子树除外）
  if (READ_TOOLS.has(name) && inHome) {
    const rest = lower.slice(lower.indexOf(home) + home.length).replace(/^[/\\]+/, "")
    const allowed = ALLOWED_SUBTREES.some((s) => rest === s || rest.startsWith(s + "/"))
    if (!allowed) {
      return `⛔ 配置目录禁止由 AI 读取（已拦截）：${p}\n安全配置（连接凭据 / API 密钥 / 模型配置）仅限你本人手动查看配置目录。`
    }
  }

  // 文件名级拦截（覆盖任何位置的配置副本）
  if (refsProtected) {
    if (READ_TOOLS.has(name)) {
      return `⛔ 敏感配置文件禁止由 AI 读取（已拦截）：${p}\n安全配置（连接凭据 / API 密钥 / 模型配置）仅限你本人手动查看配置目录。`
    }
    if (WRITE_TOOLS.has(name)) {
      return `⛔ 配置文件禁止由 AI 直接修改（已拦截，未写入）：${p}\n安全配置（连接凭据 / API 密钥 / 只读开关 / 模型配置）只能由你在配置目录手动编辑，改完重启服务生效。`
    }
  }

  return undefined
}

/** 一次写调用的门禁决策 */
export type WriteDecision =
  | { kind: "deny"; reason: string }
  | { kind: "ask"; reason: string }
  | { kind: "allow" }

export interface DecideInput {
  toolName: string
  args: unknown
  readOnly: boolean
  connectionDirty: boolean
  windowApproved: boolean
  /** DSH 当前会话开启「完全权限」（danger-full-access）时免弹窗（硬安全规则仍保留） */
  fullAccess?: boolean
}

/** 纯决策函数：硬规则优先 → 完全权限 / 授权窗口 → ask */
export function decideWriteApproval(input: DecideInput): WriteDecision {
  if (input.readOnly) {
    return { kind: "deny", reason: `⛔ 只读模式（security.readOnly 未显式关闭即生效），写操作被拒绝。如需写入请在 ${sapbuddyPath("connections.json")} 关闭 readOnly。` }
  }
  if (input.connectionDirty && input.toolName !== "get_connected_systems" && input.toolName !== "switch_sap_connection") {
    return { kind: "deny", reason: "⛔ SAP 连接配置已变更，必须先调用 get_connected_systems 或 switch_sap_connection 确认当前连接，然后再重试本操作。" }
  }
  const ns = namespaceViolation(input.args)
  if (ns) return { kind: "deny", reason: `⛔ ${ns}` }
  if (input.fullAccess || input.windowApproved) return { kind: "allow" }
  return { kind: "ask", reason: "写操作需要人工确认：本次批准后，当前任务内后续所有代码写入与激活均自动放行，不再重复弹窗。请回复“确认/批准”或在审批弹窗中批准。" }
}

export interface DecideDebugInput {
  toolName: string
  connectionId: string
  connectionDirty: boolean
  sessionApproved: boolean
  /** DSH 当前会话开启「完全权限」（danger-full-access）时免弹窗 */
  fullAccess?: boolean
}

/** 调试审批纯决策函数：全系统放开（不受 readOnly/T000/命名空间限制），完全权限免弹窗，普通模式按「会话 + 连接 ID」人工确认一次 */
export function decideDebugApproval(input: DecideDebugInput): WriteDecision {
  if (input.connectionDirty && input.toolName !== "get_connected_systems" && input.toolName !== "switch_sap_connection") {
    return { kind: "deny", reason: "⛔ SAP 连接配置已变更，必须先调用 get_connected_systems 或 switch_sap_connection 确认当前连接，然后再重试本操作。" }
  }
  if (input.fullAccess || input.sessionApproved) return { kind: "allow" }
  return {
    kind: "ask",
    reason: `调试操作（连接 ${input.connectionId}）需要人工确认：批准后当前任务内该连接的后续调试将自动放行（不影响代码写入权限；切换 SAP 系统将重新确认）。请回复“确认/批准”或在审批弹窗中批准。`,
  }
}

/**
 * abap_wiki 知识库只读门禁：mcp__abap_wiki__ 写类工具（append/create/update/patch/delete/rename 等）
 * 一律直接拦截，不可人工确认放行（知识库只读）；其他 MCP 服务器（如 mcp__sap_mcp_dev__*）不受影响。
 * 工具命名遵循 DSH 的 mcp__<server>__<tool> 双下划线规范。
 */
const WIKI_WRITE_RE = /^mcp__abap_wiki__(append|create|update|patch|delete|rename|write|edit|move|remove|set)(_|$)/i
export function wikiWriteViolation(name: string): string | undefined {
  if (WIKI_WRITE_RE.test(name)) {
    return `⛔ 知识库为只读参考，已直接拦截（未执行）：${name}\n禁止向 abap_wiki 知识库做任何写入（创建/修改/删除笔记均不允许）。\n如需新增或修改知识库分析，请提示用户手动在 Obsidian 中编辑，不要再次尝试写入。`
  }
  return undefined
}

/** 从 UserMessage.content 提取文本（ContentBlock[] 中取 text 块） */
export function extractUserText(message: { content?: unknown } | undefined): string {
  const blocks = message?.content
  if (!Array.isArray(blocks)) return ""
  return blocks
    .filter((b): b is { type: string; text: string } => Boolean(b && (b as { type?: string }).type === "text"))
    .map((b) => b.text)
    .join("\n")
}

interface AgentLike {
  session?: { id?: unknown; sessionId?: unknown }
}

interface ExecLike {
  name: string
  arguments: unknown
  callId?: string
  agent?: AgentLike
}

function sessionKeyOf(agent?: AgentLike): string {
  const s = agent?.session
  const id = s?.id ?? s?.sessionId
  return typeof id === "string" && id.trim() ? id.trim() : "__global__"
}

/** 检测当前 DSH 会话是否开启了「完全权限」（danger-full-access） */
export function isFullAccessSession(ctx: { get: (name: string) => unknown }, agent?: AgentLike): boolean {
  const session = agent?.session
  if (!session) return false
  try {
    const presets = ctx.get("permissionPresets") as { current?: (s: unknown) => string } | undefined
    if (typeof presets?.current === "function" && presets.current(session) === "danger-full-access") {
      return true
    }
  } catch { /* ignore */ }
  return false
}

function writeConnectionId(args?: unknown): string | undefined {
  const value = (args as Record<string, unknown> | undefined)?.connectionId
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined
}

/** 门禁依赖（可注入，便于测试；默认读真实配置） */
export interface GateDeps {
  isReadOnly: (connectionId?: string) => boolean
  isConnectionDirty: () => boolean
  isWriteApproved: (sessionKey?: string) => boolean
  approveWriteSession: (sessionKey?: string) => void
  approvalWindowMs: () => number
  setWriteApprovalWindow: (ms?: number) => void
  isDebugApproved: (connId?: string, sessionKey?: string) => boolean
  approveDebugConnection: (connId?: string, sessionKey?: string) => void
  markPendingDebugApproval: (connId?: string, sessionKey?: string) => void
  resolveDebugConnectionKey: (args?: unknown) => string
  isFullAccess?: (agent?: AgentLike) => boolean
  handleUserMessage: (text: string, sessionKey?: string) => void
}

const defaultDeps: GateDeps = {
  isReadOnly,
  isConnectionDirty,
  isWriteApproved,
  approveWriteSession,
  approvalWindowMs,
  setWriteApprovalWindow,
  isDebugApproved,
  approveDebugConnection,
  markPendingDebugApproval,
  resolveDebugConnectionKey,
  handleUserMessage,
}

/**
 * 安装写门禁三层结构。
 * @param ctx 插件上下文（preset 作用域；需要 get/on/effect）
 * @param deps 可选依赖注入（测试用）
 * @returns 全部 disposer（由调用方统一挂到 ctx.effect）
 */
export function installWriteGate(
  ctx: {
    get: (name: string) => unknown
    on: (name: string, listener: (...args: any[]) => unknown, options?: { prepend?: boolean }) => () => void
  },
  deps: Partial<GateDeps> = {},
): Array<() => void> {
  const d: GateDeps = { ...defaultDeps, ...deps }
  const checkFullAccess = (agent?: AgentLike): boolean =>
    d.isFullAccess ? d.isFullAccess(agent) : isFullAccessSession(ctx, agent)
  const disposers: Array<() => void> = []
  const tools = ctx.get("tools") as { guard?: (fn: (exec: ExecLike) => string | undefined) => () => void } | undefined
  const pendingByCallId = new Map<string, { kind: "write" | "debug"; sessionKey: string; connKey: string }>()
  const inflightApprovals = new Map<string, Promise<unknown>>()

  // 1) 同步单调硬规则 guard（配置保护对所有工具生效；写门禁仅对写工具）
  if (tools?.guard) {
    disposers.push(
      tools.guard((exec: ExecLike) => {
        // abap_wiki 知识库只读：对 MCP 写工具（含非 sapbuddy 工具）直接硬拦截
        const wv = wikiWriteViolation(exec.name)
        if (wv) return wv
        const cv = configPathViolation(exec.name, exec.arguments)
        if (cv) return cv
        const sessionKey = sessionKeyOf(exec.agent)
        const fullAccess = checkFullAccess(exec.agent)
        if (isDebugTool(exec.name)) {
          const connKey = d.resolveDebugConnectionKey(exec.arguments)
          const decision = decideDebugApproval({
            toolName: exec.name,
            connectionId: connKey,
            connectionDirty: d.isConnectionDirty(),
            sessionApproved: d.isDebugApproved(connKey, sessionKey),
            fullAccess,
          })
          return decision.kind === "deny" ? decision.reason : undefined
        }
        if (!isWriteTool(exec.name)) return undefined
        const decision = decideWriteApproval({
          toolName: exec.name,
          args: exec.arguments,
          readOnly: d.isReadOnly(writeConnectionId(exec.arguments)),
          connectionDirty: d.isConnectionDirty(),
          windowApproved: d.isWriteApproved(sessionKey),
          fullAccess,
        })
        return decision.kind === "deny" ? decision.reason : undefined
      }),
    )
  }

  // 2) pre-execute ask 门：完全权限免弹窗；普通模式按会话只弹一次
  disposers.push(
    ctx.on("tools/pre-execute", async (exec: ExecLike, next: () => Promise<unknown>) => {
      const sessionKey = sessionKeyOf(exec.agent)
      const fullAccess = checkFullAccess(exec.agent)
      if (isDebugTool(exec.name)) {
        const connKey = d.resolveDebugConnectionKey(exec.arguments)
        const decision = decideDebugApproval({
          toolName: exec.name,
          connectionId: connKey,
          connectionDirty: d.isConnectionDirty(),
          sessionApproved: d.isDebugApproved(connKey, sessionKey),
          fullAccess,
        })
        if (decision.kind === "ask") {
          d.markPendingDebugApproval(connKey, sessionKey)
          if (exec.callId) pendingByCallId.set(exec.callId, { kind: "debug", sessionKey, connKey })
          return { kind: "ask", reason: decision.reason }
        }
        return next()
      }
      if (!isWriteTool(exec.name)) return next()
      const decision = decideWriteApproval({
        toolName: exec.name,
        args: exec.arguments,
        readOnly: d.isReadOnly(writeConnectionId(exec.arguments)),
        connectionDirty: d.isConnectionDirty(),
        windowApproved: d.isWriteApproved(sessionKey),
        fullAccess,
      })
      if (decision.kind === "ask") {
        if (exec.callId) pendingByCallId.set(exec.callId, { kind: "write", sessionKey, connKey: "*" })
        return { kind: "ask", reason: decision.reason }
      }
      return next()
    }),
  )

  // Web GUI 审批弹窗前置拦截（prepend: true 确保早于 Web UI 应答器运行）：
  // 1) 批准后立即开启会话级授权（写与调试严格隔离），后续修改其他程序不再弹窗；
  // 2) 并发批次内多个同类工具共享同一个审批弹窗，彻底杜绝连环弹窗。
  disposers.push(
    ctx.on(
      "approval/request",
      async (
        request: { toolName?: string; callId?: string; agent?: AgentLike; arguments?: unknown },
        next: () => Promise<unknown>,
      ) => {
        const toolName = request?.toolName ?? ""
        const pending = request?.callId ? pendingByCallId.get(request.callId) : undefined
        const isDbg = pending ? pending.kind === "debug" : isDebugTool(toolName)
        const isWrt = pending ? pending.kind === "write" : isWriteTool(toolName)
        if (!isDbg && !isWrt) return next()

        const sessionKey = pending?.sessionKey ?? sessionKeyOf(request?.agent)
        const connKey = pending?.connKey ?? (isDbg ? d.resolveDebugConnectionKey(request?.arguments) : "*")
        const alreadyApproved = () => (isDbg ? d.isDebugApproved(connKey, sessionKey) : d.isWriteApproved(sessionKey))
        const grant = () => {
          if (isDbg) {
            d.approveDebugConnection(connKey, sessionKey)
          } else {
            d.approveWriteSession(sessionKey)
            d.setWriteApprovalWindow(d.approvalWindowMs())
          }
        }

        if (checkFullAccess(request?.agent) || alreadyApproved()) {
          if (request?.callId) pendingByCallId.delete(request.callId)
          return "allowed-once"
        }

        const inflightKey = `${isDbg ? "debug" : "write"}::${sessionKey}::${connKey}`
        const existing = inflightApprovals.get(inflightKey)
        if (existing) {
          const shared = await existing
          if (request?.callId) pendingByCallId.delete(request.callId)
          return shared
        }

        let run: Promise<unknown> | undefined
        run = (async () => {
          try {
            const outcome = await next()
            if (outcome === "allowed-once") grant()
            return outcome
          } finally {
            if (inflightApprovals.get(inflightKey) === run) inflightApprovals.delete(inflightKey)
            if (request?.callId) pendingByCallId.delete(request.callId)
          }
        })()
        inflightApprovals.set(inflightKey, run)
        return run
      },
      { prepend: true },
    ),
  )

  // 兜底：只要待审批的 callId 实际进入了 tools/execute，就证明已获批准，立刻同步开启会话授权
  disposers.push(
    ctx.on("tools/execute", async (exec: ExecLike, next: () => Promise<unknown>) => {
      const pending = exec?.callId ? pendingByCallId.get(exec.callId) : undefined
      if (pending) {
        pendingByCallId.delete(exec.callId!)
        if (pending.kind === "debug") {
          d.approveDebugConnection(pending.connKey, pending.sessionKey)
        } else {
          d.approveWriteSession(pending.sessionKey)
          d.setWriteApprovalWindow(d.approvalWindowMs())
        }
      }
      return next()
    }),
  )

  // 3) 用户消息 → 确认词/拒绝词 → 授权窗口（headless/CLI 回退）
  disposers.push(
    ctx.on("agent/inbox/claimed", (payload: { message?: { content?: unknown }; agent?: AgentLike }) => {
      d.handleUserMessage(extractUserText(payload?.message), sessionKeyOf(payload?.agent))
    }),
  )

  return disposers
}
