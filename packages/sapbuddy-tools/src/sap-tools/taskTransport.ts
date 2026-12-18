/**
 * 任务级共享传输请求：一个需求内的多个对象尽量放同一个请求，
 * 避免"一个对象建一个请求"（用户痛点）；同时在常驻 MCP 进程跨任务时，
 * 只要传入新的 requestText 就自动建新请求，避免误沿用上一任务的请求。
 *
 * 规则：
 * - $TMP 对象不建请求（工具层判断）。
 * - 用户指定 requestNumber → 用用户指定的，并作为本需求共享请求。
 * - 用户传入非空 requestText（且未指定 requestNumber）：
 *   仅当缓存条目的 requestText 与之完全一致时才复用；若缓存为空、来自早期 requestNumber
 *   或描述不同（新任务），返回 undefined 触发自动新建独立请求。
 * - 两者都未传 → 复用当前（连接+开发包）的共享请求；没有则自动新建。
 * - 新需求开始（DSH 写授权批准）、取消或请求释放时重置/清理。
 */
interface ActiveRequestEntry {
  requestNumber: string
  requestText?: string
}

const active = new Map<string, ActiveRequestEntry>()

function key(connId: string, devClass: string): string {
  return `${connId.toLowerCase()}|${String(devClass || "").toUpperCase()}`
}

/** 取本需求当前共享请求号（传入新 requestText 时不复用不同描述的旧请求） */
export function getActiveRequest(connId: string, devClass: string, requestText?: string): string | undefined {
  const entry = active.get(key(connId, devClass))
  if (!entry) return undefined
  const wanted = typeof requestText === "string" ? requestText.trim() : ""
  if (wanted) {
    return entry.requestText === wanted ? entry.requestNumber : undefined
  }
  return entry.requestNumber
}

/** 记住本需求共享请求号（用户指定或自动新建后调用） */
export function setActiveRequest(connId: string, devClass: string, requestNumber: string, requestText?: string): void {
  if (!requestNumber) return
  const k = key(connId, devClass)
  const normalizedText = typeof requestText === "string" && requestText.trim() ? requestText.trim() : undefined
  const existing = active.get(k)
  // 若再次显式指定同一个 requestNumber 且未传新描述，保留原有 requestText，避免同任务内后续同描述调用误判为新任务
  const finalText = normalizedText ?? (existing?.requestNumber === requestNumber ? existing.requestText : undefined)
  active.set(k, { requestNumber, requestText: finalText })
}

/** 释放某个传输请求后从缓存移除，防止常驻 MCP 进程继续沿用已释放请求 */
export function clearActiveRequest(requestNumber: string): void {
  const target = String(requestNumber || "").trim().toUpperCase()
  if (!target) return
  for (const [k, entry] of active.entries()) {
    if (entry.requestNumber.toUpperCase() === target) {
      active.delete(k)
    }
  }
}

/** 新需求开始（用户批准写操作）或取消（拒绝）时重置 */
export function resetActiveRequests(): void {
  active.clear()
}
