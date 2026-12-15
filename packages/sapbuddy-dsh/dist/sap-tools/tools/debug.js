/**
 * 工具组：ABAP ADT 调试器（3 个高内聚工具，全系统可用，独立会话连接不阻塞主池）
 * - abap_debug_run     全自动无 GUI 调试（PROG/P、CLAS、通用动态 SUBMIT 驱动、pause 移交交互）
 * - abap_debug_session 断点增删查 + 外部挂载 attach / detach / status
 * - abap_debug_control 单步 / 看变量 / 分页导内表 / 调用栈 / 改变量 / 强杀终止
 */
import { z } from "zod";
import { ADTClient, session_types } from "abap-adt-api";
import { createIsolatedClient, getClient, getConnection, onClientsReset } from "../adtManager.js";
import { connectionIdSchema, findObject, getOptimalObjectURI, objectTypeSchema, readSourceSmart, requireObject, resolveConnectionId, sanitizeErrMsg, toToolError, } from "./shared.js";
import { debuggeePassport, encodeFuncRunnerPayload, encodeRunnerPayload, extractErrorSubtype, findAfterCallBreakpointLine, findInjectBreakpointLine, GENERIC_RUNNER_ABAP_SOURCE, GENERIC_RUNNER_DEFAULT_NAME, isVariableChangeDenied, newDebugIds, normalizeDebugVariables, parseDebuggeeXml, runnerSupportsFunc, sleep, } from "./debugHelper.js";
const debugStates = new Map();
/** 供测试或连接重置清理本地调试状态 */
export async function cleanupDebugSession(connId) {
    const id = connId.toLowerCase();
    const st = debugStates.get(id);
    if (!st)
        return { listenerDeleted: false, hadSession: false };
    debugStates.delete(id);
    let listenerDeleted = false;
    try {
        await st.client.debuggerDeleteListener(st.mode, st.terminalId, st.ideId, st.user);
        listenerDeleted = true;
    }
    catch {
        /* listener 可能已超时或已被内核回收 */
    }
    for (const c of [st.client, st.runnerClient]) {
        if (!c)
            continue;
        try {
            await c.logout();
        }
        catch {
            /* ignore */
        }
    }
    return { listenerDeleted, hadSession: true };
}
/** 测试专用：强制清空本地调试状态表（不发网络请求） */
export function __resetDebugStatesForTest() {
    debugStates.clear();
}
// 连接配置变更时自动清理残留调试会话
onClientsReset(() => {
    for (const id of [...debugStates.keys()]) {
        void cleanupDebugSession(id);
    }
});
function httpOf(client) {
    const h = client.httpClient;
    if (!h || typeof h.request !== "function") {
        throw new Error("当前 ADTClient 缺少 httpClient，无法发起调试协议请求");
    }
    return h;
}
async function openStatefulDebugClient(connId) {
    const client = createIsolatedClient(connId);
    await client.login();
    client.stateful = session_types.stateful;
    return client;
}
/** 解析任意 ABAP 源码对象（PROG/P、PROG/I、CLAS/OC、FUGR/FF、FUGR/I 等）的源码 URI（断点必须打在源码 include 上） */
async function resolveDebugSourceUrl(connId, objectName, objectType) {
    const obj = await requireObject(connId, objectName, objectType);
    const objUri = obj["adtcore:uri"];
    const resolvedType = obj["adtcore:type"] || objectType || "";
    const resolvedName = (obj["adtcore:name"] || objectName).toUpperCase();
    const readClient = await getClient(connId);
    try {
        const structure = await readClient.objectStructure(objUri);
        const main = ADTClient.mainInclude(structure);
        if (main)
            return { sourceUrl: main, objectUri: objUri, objectType: resolvedType, objectName: resolvedName };
    }
    catch {
        /* 回退到按类型推导的 /source/main */
    }
    return {
        sourceUrl: getOptimalObjectURI(resolvedType, objUri),
        objectUri: objUri,
        objectType: resolvedType,
        objectName: resolvedName,
    };
}
async function fetchStackSummary(client, semanticURIs = false) {
    try {
        const st = await client.debuggerStackTrace(semanticURIs);
        return (st?.stack ?? []).slice(0, 20).map((s) => ({
            position: s.stackPosition,
            type: "stackType" in s ? s.stackType : undefined,
            program: s.programName,
            include: s.includeName,
            line: s.line,
            eventType: s.eventType,
            eventName: s.eventName,
            systemProgram: s.systemProgram,
        }));
    }
    catch {
        return [];
    }
}
const TABLE_ROW_BATCH_SIZE = 20;
/** 批量读取多个变量值（优先单次 HTTP 批量取，若个别变量名不存在导致整批报错则自动回退逐个容错） */
async function readVariablesBatch(client, names) {
    const cleaned = [...new Set(names.map((n) => String(n).trim().toUpperCase()).filter(Boolean))];
    const values = {};
    const details = [];
    const errors = [];
    if (cleaned.length === 0)
        return { values, details, errors };
    try {
        const raw = normalizeDebugVariables(await client.debuggerVariables(cleaned));
        for (const v of raw) {
            const key = String(v.NAME || v.ID || "").toUpperCase();
            if (key)
                values[key] = v.VALUE ?? null;
            details.push(v);
        }
        for (const n of cleaned) {
            if (!Object.prototype.hasOwnProperty.call(values, n))
                values[n] = null;
        }
        return { values, details, errors };
    }
    catch {
        // 个别变量在当前作用域不存在时，逐个读取避免连坐
        for (const n of cleaned) {
            try {
                const list = normalizeDebugVariables(await client.debuggerVariables([n]));
                values[n] = list[0] ? list[0].VALUE ?? null : null;
                if (list[0])
                    details.push(list[0]);
            }
            catch (e) {
                errors.push(`${n}: ${sanitizeErrMsg(e, 150)}`);
            }
        }
        return { values, details, errors };
    }
}
async function readInternalTable(client, tableName, startRow = 1, maxRows = 50) {
    const name = tableName.trim().toUpperCase();
    const rowBase = name.endsWith("[]") ? name.slice(0, -2) : name;
    const summaryRaw = await client.debuggerVariables([name]);
    const summary = normalizeDebugVariables(summaryRaw);
    const total = Number(summary[0]?.TABLE_LINES ?? 0);
    const from = Math.max(1, Math.floor(startRow));
    const limit = Math.max(1, Math.min(500, Math.floor(maxRows)));
    const end = Math.min(total, from + limit - 1);
    const rows = [];
    // 按每批 TABLE_ROW_BATCH_SIZE 行批量调用 debuggerChildVariables，将 N 次 HTTP 压缩为 ceil(N/20) 次
    for (let batchStart = from; batchStart <= end; batchStart += TABLE_ROW_BATCH_SIZE) {
        const batchEnd = Math.min(end, batchStart + TABLE_ROW_BATCH_SIZE - 1);
        const rowIds = [];
        for (let i = batchStart; i <= batchEnd; i++)
            rowIds.push(`${rowBase}[${i}]`);
        const child = await client.debuggerChildVariables(rowIds);
        const rowMap = new Map();
        for (const id of rowIds)
            rowMap.set(id, {});
        // 优先通过 hierarchies 建立 CHILD_ID → PARENT_ID 映射，兼容部分内核字段名不带 rowId 前缀的情况
        const childToParent = new Map();
        for (const h of child?.hierarchies ?? []) {
            if (h?.CHILD_ID && h?.PARENT_ID) {
                childToParent.set(String(h.CHILD_ID), String(h.PARENT_ID));
            }
        }
        for (const v of child?.variables ?? []) {
            const vid = String(v.ID || "");
            const vname = String(v.NAME || vid);
            let parentId = childToParent.get(vid);
            if (!parentId) {
                parentId = rowIds.find((rid) => vid.startsWith(`${rid}-`) || vname.startsWith(`${rid}-`));
            }
            if (!parentId && rowIds.length === 1)
                parentId = rowIds[0];
            if (!parentId)
                continue;
            const row = rowMap.get(parentId);
            if (!row)
                continue;
            const key = vname.startsWith(`${parentId}-`)
                ? vname.slice(parentId.length + 1)
                : vid.startsWith(`${parentId}-`)
                    ? vid.slice(parentId.length + 1)
                    : vname;
            row[key] = v.VALUE;
        }
        // 扁平内表（如 TABLE OF STRING / CHAR）：未展开子字段的行合并一次 debuggerVariables 读取
        const flatIds = rowIds.filter((rid) => Object.keys(rowMap.get(rid) ?? {}).length === 0);
        if (flatIds.length > 0) {
            const flatVars = normalizeDebugVariables(await client.debuggerVariables(flatIds));
            const flatMap = new Map();
            for (const fv of flatVars) {
                const fid = String(fv.ID || fv.NAME || "");
                if (fid)
                    flatMap.set(fid, fv.VALUE ?? null);
            }
            for (const rid of flatIds) {
                const row = rowMap.get(rid);
                row.value = flatMap.has(rid) ? flatMap.get(rid) : null;
            }
        }
        for (const rid of rowIds)
            rows.push(rowMap.get(rid));
    }
    return { totalRows: total, startRow: from, returned: rows.length, rows };
}
async function terminateActiveDebuggee(client) {
    try {
        await httpOf(client).request("/sap/bc/adt/debugger?method=terminateDebuggee", {
            method: "POST",
            timeout: 20_000,
            headers: { Accept: "application/xml" },
        });
        return null;
    }
    catch (err) {
        const sub = extractErrorSubtype(err);
        // SAP 正常终止 debuggee 时常返回 HTTP 500 AdiFailed + subtype=terminateDebuggee
        if (sub.toLowerCase().includes("terminatedebuggee"))
            return null;
        return `terminateDebuggee(${sub || sanitizeErrMsg(err, 120)})`;
    }
}
async function getOrCreateSessionState(connId, mode, user) {
    const id = connId.toLowerCase();
    let st = debugStates.get(id);
    if (!st) {
        const conf = getConnection(id);
        const client = await openStatefulDebugClient(id);
        st = {
            client,
            ...newDebugIds(),
            mode: mode ?? "user",
            user: (user || conf.username).toUpperCase(),
            debuggee: null,
            attached: false,
            listening: false,
            breakpoints: [],
        };
        debugStates.set(id, st);
    }
    else {
        if (mode)
            st.mode = mode;
        if (user)
            st.user = user.toUpperCase();
    }
    return st;
}
/** 在后台启动非阻塞 ADT 监听器，命中断点瞬间自动执行 debuggerAttach 并保存状态 */
function launchBackgroundListener(st, timeoutSeconds) {
    st.listening = true;
    st.listenUser = st.user;
    st.listenExpiresAt = Date.now() + timeoutSeconds * 1000;
    st.lastListenError = undefined;
    const p = httpOf(st.client)
        .request("/sap/bc/adt/debugger/listeners", {
        method: "POST",
        qs: {
            debuggingMode: st.mode,
            requestUser: st.user,
            terminalId: st.terminalId,
            ideId: st.ideId,
            timeout: String(timeoutSeconds),
            checkConflict: "false",
            isNotifiedOnConflict: "false",
        },
        timeout: (timeoutSeconds + 15) * 1000,
        headers: { Accept: "application/xml, */*" },
    })
        .then(async (response) => {
        const dg = parseDebuggeeXml(response.body ?? "");
        if (!dg || !dg.DEBUGGEE_ID) {
            st.listening = false;
            st.listenExpiresAt = undefined;
            st.lastListenError = "监听器已返回，但未解析出有效 DEBUGGEE_ID。";
            return {
                status: "no_debuggee",
                message: st.lastListenError,
                raw: String(response.body ?? "").slice(0, 500),
            };
        }
        await st.client.debuggerAttach(st.mode, dg.DEBUGGEE_ID, st.user);
        st.debuggee = dg;
        st.attached = true;
        st.listening = false;
        st.listenExpiresAt = undefined;
        const stack = await fetchStackSummary(st.client);
        return { status: "attached", debuggee: dg, stack };
    })
        .catch((err) => {
        st.listening = false;
        st.listenExpiresAt = undefined;
        const sub = extractErrorSubtype(err);
        if (sub.toLowerCase().includes("autoattachtimeout")) {
            const msg = `等待 ${timeoutSeconds}s 超时，未捕获到用户 ${st.user} 的断点触发。请重新调用 start_listen 后再触发。`;
            st.lastListenError = msg;
            return { status: "timeout", message: msg };
        }
        const msg = sanitizeErrMsg(err);
        st.lastListenError = msg;
        return { status: "error", message: msg };
    })
        .finally(() => {
        if (st.listenPromise === p)
            st.listenPromise = undefined;
    });
    st.listenPromise = p;
    return p;
}
function requireAttachedSession(connId) {
    const st = debugStates.get(connId.toLowerCase());
    if (!st || !st.attached) {
        throw new Error("当前连接没有已挂载的 ABAP 调试会话。请先调用 abap_debug_session(action=\"attach\") 等待外部触发，" +
            "或用 abap_debug_run(..., afterStop=\"pause\") 停在断点后再执行单步/变量检查。");
    }
    return st;
}
// ─── 1. abap_debug_run ──────────────────────────────────────────────────────
const breakpointItemSchema = z.object({
    program: z.string().optional().describe("断点所在对象名（默认等于 programName；可指向 SUBMIT 进入的报表、INCLUDE、类或函数模块）"),
    objectType: objectTypeSchema,
    line: z.number().int().min(1).describe("断点行号（1-based；建议先用 abap_debug_session set_breakpoint 试设确认可断）"),
    condition: z.string().optional().describe("可选条件断点表达式，如 COUNTER = 2"),
});
const selectionParamSchema = z.object({
    name: z.string().describe("选择屏幕参数或 SELECT-OPTIONS 名称，如 P_WERKS / S_MATNR"),
    kind: z.enum(["P", "S"]).optional().describe("P=Parameter（默认），S=Select-Option"),
    sign: z.enum(["I", "E"]).optional().describe("I=包含（默认），E=排除"),
    option: z.string().optional().describe("EQ（默认）/ NE / BT / NB / CP / NP / GE / GT / LE / LT"),
    low: z.string().optional().describe("低值（单值参数可直接填 value 或 low）"),
    high: z.string().optional().describe("高值（BT/NB 时填）"),
    value: z.string().optional().describe("low 的简写别名"),
});
export const debugRunTool = {
    name: "abap_debug_run",
    title: "ABAP Automated Headless Debug Run",
    debug: true,
    description: "全自动无 SAP GUI 调试执行：在 terminal 模式下设断点 → 携带 SAP-PASSPORT 执行报表（PROG/P）、可执行类（IF_OO_ADT_CLASSRUN，CLAS）或函数模块（FUGR/FF / FUNC）" +
        "→ 命中后捕获调用栈、变量与内表 → 收尾（默认 terminate 强杀，杜绝误写库或无 GUI 屏幕报错）。" +
        "报表传 selectionParams/variant 或调试函数模块（FUGR/FF + funcParams）时，自动通过通用动态驱动（默认 ZDBG_SAPBUDDY_RUNNER）经 debuggerSetVariableValue 注入参数并动态 SUBMIT / CALL FUNCTION，" +
        "支持标量、深层结构与内表入参，无需每次新建 $TMP 程序；若驱动未部署/需升级或账号缺 S_DEVELOP(DEBUG 02) 权限，会返回标准源码与明确降级指引。" +
        "afterStop=\"pause\" 可在命中断点后保持会话暂停，立即移交 abap_debug_control 单步调试。",
    inputSchema: z.object({
        programName: z.string().describe("目标可执行报表（PROG/P）、实现 IF_OO_ADT_CLASSRUN 的类（CLAS）或函数模块名（FUGR/FF，如 Z_DEMO_FM）"),
        objectType: z
            .enum(["PROG/P", "PROG", "CLAS/OC", "CLAS", "FUGR/FF", "FUNC"])
            .optional()
            .describe("入口类型：PROG/P（报表）、CLAS/OC（可执行类）或 FUGR/FF（函数模块）；省略时自动识别"),
        breakpoints: z
            .array(breakpointItemSchema)
            .optional()
            .describe("断点列表（可指向被 SUBMIT/CALL FUNCTION 进入的程序、函数模块、INCLUDE 或类）；函数模块省略断点时默认停在调用结束处并返回 GV_FUNC_OUT/GV_SUBRC"),
        selectionParams: z
            .array(selectionParamSchema)
            .optional()
            .describe("选择屏幕参数列表（仅报表有效）；传入后自动走通用动态驱动 SUBMIT 注入参数"),
        variant: z
            .string()
            .optional()
            .describe("选择屏幕变式名（仅报表有效）；传入后自动走通用动态驱动 USING SELECTION-SET"),
        funcParams: z
            .record(z.string(), z.unknown())
            .optional()
            .describe("函数模块（FUGR/FF）入参键值对：支持标量、深层结构对象与内表数组，例如 { IS_DATA: { BODY: { ... } } }"),
        runnerProgram: z
            .string()
            .optional()
            .describe(`通用动态驱动名，默认 ${GENERIC_RUNNER_DEFAULT_NAME}`),
        variables: z.array(z.string()).optional().describe("显式抓取的变量名列表"),
        captureGlobals: z.boolean().optional().describe("是否抓取 @GLOBALS 全局变量（默认 true）"),
        tables: z.array(z.string()).optional().describe("要导出的内表变量名列表，如 [\"GT_OUT\"]"),
        maxRows: z.number().int().min(1).max(500).optional().describe("每张内表最大导出行数（默认 50，上限 500）"),
        afterStop: z
            .enum(["terminate", "continue", "pause"])
            .optional()
            .describe("命中捕获后的收尾方式：terminate=强杀（默认，最安全）；continue=放行跑完；pause=保持暂停移交 abap_debug_control 交互单步"),
        timeoutSeconds: z.number().int().min(5).max(300).optional().describe("监听等待超时秒数（默认 60）"),
        connectionId: connectionIdSchema,
    }),
    async execute(args) {
        let listenerClient;
        let runnerClient;
        let keepAlive = false;
        const ids = newDebugIds();
        let user = "";
        try {
            const connId = await resolveConnectionId(args.connectionId);
            const conf = getConnection(connId);
            user = conf.username.toUpperCase();
            const targetName = String(args.programName ?? "").trim().toUpperCase();
            if (!targetName)
                return "工具执行失败: programName 不能为空。";
            const normalizedInputType = args.objectType === "FUNC" ? "FUGR/FF" : args.objectType;
            const explicitFunc = normalizedInputType === "FUGR/FF" || args.funcParams !== undefined;
            const afterStop = args.afterStop ?? "terminate";
            const timeoutSeconds = Math.max(5, Math.min(300, Number(args.timeoutSeconds ?? 60)));
            // 1) 解析入口对象（PROG/P、CLAS/OC 或 FUGR/FF；未传 objectType 且普通搜索未命中时自动按 FUGR/FF 反查 TFDIR）
            let targetObj;
            try {
                targetObj = await resolveDebugSourceUrl(connId, targetName, explicitFunc ? "FUGR/FF" : normalizedInputType);
            }
            catch (firstErr) {
                if (!normalizedInputType) {
                    targetObj = await resolveDebugSourceUrl(connId, targetName, "FUGR/FF");
                }
                else {
                    throw firstErr;
                }
            }
            const resolvedUpperType = targetObj.objectType.toUpperCase();
            const isClassEntry = normalizedInputType === "CLAS" || normalizedInputType === "CLAS/OC" || resolvedUpperType.startsWith("CLAS");
            const isFuncEntry = explicitFunc || resolvedUpperType === "FUGR/FF" || resolvedUpperType === "FUNC";
            const useReportRunner = Boolean(!isFuncEntry && ((args.selectionParams && args.selectionParams.length > 0) || (args.variant && args.variant.trim())));
            const useGenericRunner = isFuncEntry || useReportRunner;
            if (useReportRunner && isClassEntry) {
                return JSON.stringify({
                    status: "invalid_argument",
                    message: "selectionParams / variant 仅适用于可执行报表（PROG/P），不适用于类（CLAS/OC）。",
                }, null, 2);
            }
            // 2) 若使用通用动态驱动（带参报表 SUBMIT 或函数模块动态 CALL FUNCTION），检查驱动存在性、版本并定位注入断点行
            const runnerProg = String(args.runnerProgram || GENERIC_RUNNER_DEFAULT_NAME).trim().toUpperCase();
            let runnerSourceUrl = "";
            let runnerInjectLine = 0;
            let runnerAfterCallLine = 0;
            let runnerPayload = "";
            if (useGenericRunner) {
                const runnerHit = await findObject(connId, runnerProg, "PROG");
                if (!runnerHit) {
                    return JSON.stringify({
                        status: "runner_not_found",
                        runnerProgram: runnerProg,
                        message: `当前系统未找到通用动态调试驱动 ${runnerProg}，无法自动注入${isFuncEntry ? "函数模块参数" : "选择屏幕参数"}。` +
                            "请任选以下方式处理：\n" +
                            `1) 【推荐，一次部署永久复用】在开发机创建并激活 ${runnerProg}（可传输到测试/生产机），同时支持报表 SUBMIT 与函数模块动态调用；\n` +
                            "2) 【开发机降级】在开发机 $TMP 复用固定单名壳程序 ZDBG_SAPBUDDY_RUN；\n" +
                            "3) 【测试/生产机降级】使用 abap_debug_session（set_breakpoint + start_listen），由用户在 SAP GUI/CRM 触发。",
                        abapSource: GENERIC_RUNNER_ABAP_SOURCE,
                    }, null, 2);
                }
                const readClient = await getClient(connId);
                const runnerSrc = await readSourceSmart(readClient, runnerHit["adtcore:type"], runnerHit["adtcore:uri"]);
                if (isFuncEntry && !runnerSupportsFunc(runnerSrc)) {
                    return JSON.stringify({
                        status: "runner_upgrade_required",
                        runnerProgram: runnerProg,
                        message: `当前系统的 ${runnerProg} 还是 v1 版本（仅支持报表 SUBMIT），尚未包含函数模块动态 CALL FUNCTION 能力。` +
                            "请用下方最新的 v2 源码更新一次 ZDBG_SAPBUDDY_RUNNER 并激活（兼容原有报表 SUBMIT，新增 FUNC 动态调用），之后即可全自动调试任意函数模块。",
                        abapSource: GENERIC_RUNNER_ABAP_SOURCE,
                    }, null, 2);
                }
                runnerInjectLine = findInjectBreakpointLine(runnerSrc);
                if (!runnerInjectLine) {
                    return JSON.stringify({
                        status: "runner_invalid",
                        runnerProgram: runnerProg,
                        message: `已在系统找到 ${runnerProg}，但未能定位到 @SAPBUDDY_INJECT 或 IF lv_payload IS INITIAL. 注入行，请核对驱动源码是否与标准模板一致。`,
                        abapSource: GENERIC_RUNNER_ABAP_SOURCE,
                    }, null, 2);
                }
                runnerAfterCallLine = findAfterCallBreakpointLine(runnerSrc);
                const runnerResolved = await resolveDebugSourceUrl(connId, runnerProg, "PROG/P");
                runnerSourceUrl = runnerResolved.sourceUrl;
                runnerPayload = isFuncEntry
                    ? encodeFuncRunnerPayload(targetName, args.funcParams)
                    : encodeRunnerPayload({
                        program: targetName,
                        variant: args.variant,
                        selectionParams: args.selectionParams,
                    });
            }
            // 3) 解析目标断点（支持跨程序/函数模块/INCLUDE/类；函数模块未传断点时自动停在 @SAPBUDDY_AFTER_CALL 抓取返回参数）
            const stopAtAfterCall = isFuncEntry && (!Array.isArray(args.breakpoints) || args.breakpoints.length === 0) && runnerAfterCallLine > 0;
            const wantedBps = stopAtAfterCall
                ? []
                : Array.isArray(args.breakpoints) && args.breakpoints.length > 0
                    ? args.breakpoints
                    : [{ program: targetName, objectType: targetObj.objectType, line: 1 }];
            const urlCache = new Map();
            urlCache.set(`${targetName}::${targetObj.objectType}`, targetObj.sourceUrl);
            urlCache.set(`${targetName}::`, targetObj.sourceUrl);
            const bpObjects = [];
            if (useGenericRunner) {
                bpObjects.push({
                    kind: "line",
                    clientId: ids.clientId,
                    uri: { uri: runnerSourceUrl, range: { start: { line: runnerInjectLine } } },
                });
                if (stopAtAfterCall) {
                    bpObjects.push({
                        kind: "line",
                        clientId: ids.clientId,
                        uri: { uri: runnerSourceUrl, range: { start: { line: runnerAfterCallLine } } },
                    });
                }
            }
            for (const b of wantedBps) {
                if (!b || !(Number(b.line) > 0))
                    continue;
                const bpName = String(b.program || targetName).trim().toUpperCase();
                const bpType = b.objectType ? String(b.objectType).trim().toUpperCase() : "";
                const cacheKey = `${bpName}::${bpType}`;
                let bpUrl = urlCache.get(cacheKey);
                if (!bpUrl) {
                    const resolved = await resolveDebugSourceUrl(connId, bpName, bpType || undefined);
                    bpUrl = resolved.sourceUrl;
                    urlCache.set(cacheKey, bpUrl);
                }
                bpObjects.push({
                    kind: "line",
                    clientId: ids.clientId,
                    uri: { uri: bpUrl, range: { start: { line: Number(b.line) } } },
                    ...(b.condition ? { condition: b.condition } : {}),
                });
            }
            // 4) 开启两条独立 stateful 会话（不占用主连接池）
            listenerClient = await openStatefulDebugClient(connId);
            runnerClient = await openStatefulDebugClient(connId);
            const bpRes = await listenerClient.debuggerSetBreakpoints("terminal", ids.terminalId, ids.ideId, ids.clientId, bpObjects, user, "external");
            const bpsSet = (bpRes ?? []).filter((b) => Boolean(b && "id" in b && b.id));
            const rejected = (bpRes ?? []).filter((b) => Boolean(b && "errorMessage" in b && b.errorMessage));
            // 使用通用驱动时至少要有驱动断点 + 1 个目标断点生效
            const minRequiredBps = useGenericRunner ? 2 : 1;
            if (bpsSet.length < minRequiredBps) {
                return JSON.stringify({
                    status: "no_breakpoint",
                    program: targetName,
                    sourceUrl: targetObj.sourceUrl,
                    accepted: bpsSet.map((b) => b.id),
                    rejected,
                    hint: "目标行不可断（如 PERFORM/空行/注释行常被内核 REJ），请改选邻近可执行语句行并用 abap_debug_session(set_breakpoint) 试设确认。",
                }, null, 2);
            }
            // 5) 启动 terminal listener（先不 await，等 800ms 后发起 programrun / classrun）
            const listenPromise = httpOf(listenerClient)
                .request("/sap/bc/adt/debugger/listeners", {
                method: "POST",
                qs: {
                    debuggingMode: "terminal",
                    terminalId: ids.terminalId,
                    ideId: ids.ideId,
                    timeout: String(timeoutSeconds),
                    checkConflict: "false",
                    isNotifiedOnConflict: "false",
                },
                timeout: (timeoutSeconds + 20) * 1000,
                headers: { Accept: "application/xml, */*" },
            })
                .then((r) => ({ ok: true, body: r.body ?? "" }))
                .catch((err) => ({ ok: false, err }));
            await sleep(800);
            const runEndpoint = useGenericRunner
                ? `/sap/bc/adt/programs/programrun/${encodeURIComponent(runnerProg)}`
                : isClassEntry
                    ? `/sap/bc/adt/oo/classrun/${encodeURIComponent(targetName)}`
                    : `/sap/bc/adt/programs/programrun/${encodeURIComponent(targetName)}`;
            const runPromise = httpOf(runnerClient)
                .request(runEndpoint, {
                method: "POST",
                timeout: (timeoutSeconds + 30) * 1000,
                headers: {
                    Accept: "text/plain",
                    "X-sap-adt-profiling": "server-time",
                    "SAP-PASSPORT": debuggeePassport(ids),
                },
            })
                .then((r) => ({ ok: true, body: r.body ?? "" }))
                .catch((err) => ({ ok: false, err }));
            const lr = await listenPromise;
            if (!lr.ok) {
                const sub = extractErrorSubtype(lr.err);
                return JSON.stringify({
                    status: sub.toLowerCase().includes("autoattachtimeout") ? "timeout" : "listener_error",
                    message: sanitizeErrMsg(lr.err),
                    subtype: sub || undefined,
                    terminalId: ids.terminalId,
                    ideId: ids.ideId,
                    breakpoints: bpsSet.map((b) => b.id),
                }, null, 2);
            }
            const dg = parseDebuggeeXml(lr.body);
            if (!dg || !dg.DEBUGGEE_ID) {
                return JSON.stringify({
                    status: "no_debuggee",
                    raw: String(lr.body).slice(0, 500),
                }, null, 2);
            }
            // 6) Attach
            await listenerClient.debuggerAttach("terminal", dg.DEBUGGEE_ID, user);
            // 7) 通用驱动第 1 阶段：注入 LV_PAYLOAD 并继续跑到目标报表断点
            let runnerInjected = false;
            if (useGenericRunner) {
                try {
                    await listenerClient.debuggerSetVariableValue("LV_PAYLOAD", runnerPayload);
                    runnerInjected = true;
                }
                catch (err) {
                    await terminateActiveDebuggee(listenerClient);
                    await Promise.race([runPromise, sleep(3000)]);
                    const permDenied = isVariableChangeDenied(err);
                    return JSON.stringify({
                        status: "runner_inject_failed",
                        permissionDenied: permDenied,
                        runnerProgram: runnerProg,
                        error: sanitizeErrMsg(err),
                        fallback: permDenied
                            ? "当前 SAP 账号缺少调试器修改变量权限（S_DEVELOP 对象类型 DEBUG，ACTVT=02），无法向通用驱动注入参数。" +
                                "请降级为：① 开发机复用固定单名 $TMP 壳程序 ZDBG_SAPBUDDY_RUN；② 测试/生产机走 abap_debug_session（set_breakpoint + attach）由用户在 SAP GUI 输入参数触发。"
                            : "向通用驱动注入 LV_PAYLOAD 失败（已安全终止进程）。可降级为开发机单名 $TMP 壳程序复用，或测试/生产机外部挂载。",
                    }, null, 2);
                }
                try {
                    await listenerClient.debuggerStep("stepContinue");
                }
                catch (err) {
                    const sub = extractErrorSubtype(err);
                    if (sub.toLowerCase().includes("debuggeeended")) {
                        return JSON.stringify({
                            status: "breakpoint_not_hit",
                            program: targetName,
                            runnerProgram: runnerProg,
                            runnerInjected: true,
                            message: `通用驱动 ${runnerProg} 已成功注入参数并执行 SUBMIT ${targetName}，但程序执行结束仍未命中目标断点（请检查条件分支或断点行位置）。`,
                            rejected: rejected.length ? rejected : undefined,
                        }, null, 2);
                    }
                    throw err;
                }
            }
            // 8) 捕获堆栈、全局变量、指定变量、指定内表
            const stack = await fetchStackSummary(listenerClient);
            const variables = {};
            const tables = {};
            const errors = [];
            if (args.captureGlobals !== false) {
                try {
                    const g = await listenerClient.debuggerChildVariables(["@GLOBALS"]);
                    for (const v of g?.variables ?? []) {
                        variables[String(v.NAME || v.ID)] = v.VALUE;
                    }
                }
                catch (e) {
                    errors.push(`@GLOBALS: ${sanitizeErrMsg(e, 150)}`);
                }
            }
            const extraVars = stopAtAfterCall ? ["GV_FUNC_OUT", "GV_SUBRC"] : [];
            const wantedVarNames = [...(args.variables ?? []), ...extraVars]
                .map((n) => String(n).trim().toUpperCase())
                .filter((n) => n && !Object.prototype.hasOwnProperty.call(variables, n));
            if (wantedVarNames.length > 0) {
                const batch = await readVariablesBatch(listenerClient, wantedVarNames);
                Object.assign(variables, batch.values);
                errors.push(...batch.errors);
            }
            const maxRows = Math.max(1, Math.min(500, Number(args.maxRows ?? 50)));
            for (const rawName of args.tables ?? []) {
                const name = String(rawName).trim().toUpperCase();
                if (!name)
                    continue;
                try {
                    tables[name] = await readInternalTable(listenerClient, name, 1, maxRows);
                }
                catch (e) {
                    errors.push(`${name}: ${sanitizeErrMsg(e, 150)}`);
                }
            }
            // 9) 收尾：terminate（默认）/ continue / pause（移交交互式会话）
            let runOutput = null;
            let terminated = false;
            let paused = false;
            if (afterStop === "pause") {
                // 先清理该连接上旧的交互式调试会话，再接管当前暂停会话
                await cleanupDebugSession(connId);
                debugStates.set(connId.toLowerCase(), {
                    client: listenerClient,
                    runnerClient,
                    runPromise,
                    terminalId: ids.terminalId,
                    ideId: ids.ideId,
                    clientId: ids.clientId,
                    mode: "terminal",
                    user,
                    debuggee: dg,
                    attached: true,
                    listening: false,
                    breakpoints: bpsSet,
                });
                keepAlive = true;
                paused = true;
            }
            else if (afterStop === "terminate") {
                const termErr = await terminateActiveDebuggee(listenerClient);
                if (termErr)
                    errors.push(termErr);
                terminated = true;
                await Promise.race([runPromise, sleep(5000)]);
            }
            else {
                try {
                    await listenerClient.debuggerStep("stepContinue");
                }
                catch (err) {
                    const sub = extractErrorSubtype(err);
                    if (!sub.toLowerCase().includes("debuggeeended")) {
                        errors.push(`continue(${sub || sanitizeErrMsg(err, 120)})`);
                    }
                }
                const rr = await Promise.race([
                    runPromise,
                    sleep(10_000).then(() => ({ ok: false, err: new Error("run request still pending after continue") })),
                ]);
                if (rr.ok) {
                    runOutput = String(rr.body ?? "").slice(0, 4000);
                }
                else {
                    errors.push(`run: ${sanitizeErrMsg(rr.err, 150)}`);
                }
            }
            return JSON.stringify({
                status: paused ? "paused" : "stopped",
                program: targetName,
                entryType: isFuncEntry ? "FUNC" : isClassEntry ? "CLAS" : "PROG",
                ...(useGenericRunner ? { runnerProgram: runnerProg, runnerInjected } : {}),
                terminalId: ids.terminalId,
                ideId: ids.ideId,
                debuggee: dg,
                stack,
                breakpoints: bpsSet.map((b) => b.id),
                rejected: rejected.length ? rejected : undefined,
                variables,
                tables,
                runOutput,
                terminated: terminated || undefined,
                paused: paused || undefined,
                nextStep: paused
                    ? "会话已暂停并移交交互调试：可调用 abap_debug_control（step/variables/table/stack/set_variable/terminate），结束请调用 abap_debug_session(action=\"detach\")。"
                    : undefined,
                errors: errors.length ? errors : undefined,
            }, null, 2);
        }
        catch (err) {
            return toToolError(err);
        }
        finally {
            if (!keepAlive) {
                if (listenerClient) {
                    try {
                        await listenerClient.debuggerDeleteListener("terminal", ids.terminalId, ids.ideId, user);
                    }
                    catch {
                        /* ignore */
                    }
                    try {
                        await listenerClient.logout();
                    }
                    catch {
                        /* ignore */
                    }
                }
                if (runnerClient) {
                    try {
                        await runnerClient.logout();
                    }
                    catch {
                        /* ignore */
                    }
                }
            }
        }
    },
};
// ─── 2. abap_debug_session ──────────────────────────────────────────────────
export const debugSessionTool = {
    name: "abap_debug_session",
    title: "ABAP Debug Session & Breakpoints",
    debug: true,
    description: "管理交互式 ABAP 调试会话与断点：set_breakpoint（设断点/试设行号）、delete_breakpoint、list_breakpoints、" +
        "start_listen（推荐！后台非阻塞启动 SAP 监听器后立刻返回，命中瞬间自动 attach；必须先调 start_listen 再通知用户去 SAP GUI/CRM/接口触发，切勿在通知用户前调阻塞的 attach）、" +
        "attach（等待命中或复用正在运行的后台监听）、detach（清理监听并结束会话）、status（查看当前是否 listening/attached 及调用栈）。",
    inputSchema: z.object({
        action: z
            .enum(["set_breakpoint", "delete_breakpoint", "list_breakpoints", "start_listen", "attach", "detach", "status"])
            .describe("操作类型；外部触发标准流程：set_breakpoint → start_listen → 通知用户触发 → 用户回复已触发后 status/attach"),
        objectName: z.string().optional().describe("set_breakpoint 必填：对象名（程序/INCLUDE/类/函数模块）"),
        objectType: objectTypeSchema,
        line: z.number().int().min(1).optional().describe("set_breakpoint 必填：1-based 行号"),
        condition: z.string().optional().describe("set_breakpoint 可选：断点条件表达式"),
        scope: z.enum(["external", "debugger"]).optional().describe("断点作用域，默认 external"),
        index: z.number().int().min(0).optional().describe("delete_breakpoint 可选：断点序号（从 list_breakpoints 获取）"),
        breakpointId: z.string().optional().describe("delete_breakpoint 可选：按断点 ID 删除"),
        deleteAll: z.boolean().optional().describe("delete_breakpoint 可选：设为 true 清空当前会话全部已记录断点"),
        debuggingMode: z.enum(["user", "terminal"]).optional().describe("调试模式，默认 user（按 SAP 用户名捕获外部触发）"),
        debugUser: z.string().optional().describe("目标调试 SAP 用户名，默认当前连接用户"),
        timeoutSeconds: z.number().int().min(5).max(300).optional().describe("start_listen（默认 180）/ attach（默认 120）等待超时秒数，上限 300"),
        connectionId: connectionIdSchema,
    }),
    async execute(args) {
        try {
            const connId = await resolveConnectionId(args.connectionId);
            if (args.action === "status") {
                const st = debugStates.get(connId.toLowerCase());
                if (!st) {
                    return JSON.stringify({
                        connectionId: connId,
                        status: "no_session",
                        listening: false,
                        attached: false,
                        note: "当前连接尚无活跃调试会话。可调用 set_breakpoint + start_listen，或直接调用 abap_debug_run。",
                    });
                }
                const remainingSeconds = st.listening && st.listenExpiresAt ? Math.max(0, Math.round((st.listenExpiresAt - Date.now()) / 1000)) : 0;
                if (st.attached) {
                    return JSON.stringify({
                        connectionId: connId,
                        status: "attached",
                        listening: false,
                        attached: true,
                        mode: st.mode,
                        user: st.user,
                        terminalId: st.terminalId,
                        ideId: st.ideId,
                        debuggee: st.debuggee,
                        stack: await fetchStackSummary(st.client),
                        breakpointsCount: st.breakpoints.length,
                        breakpoints: st.breakpoints,
                    }, null, 2);
                }
                return JSON.stringify({
                    connectionId: connId,
                    status: st.listening ? "listening" : "not_listening",
                    listening: st.listening,
                    attached: false,
                    mode: st.mode,
                    user: st.user,
                    ...(st.listening
                        ? {
                            remainingSeconds,
                            expiresAt: st.listenExpiresAt ? new Date(st.listenExpiresAt).toISOString() : undefined,
                        }
                        : {
                            lastListenError: st.lastListenError,
                            warning: "SAP 侧当前没有活跃监听器（尚未启动或已超时失效）！切勿让用户在无监听时触发，请先调用 action=\"start_listen\"。",
                        }),
                    terminalId: st.terminalId,
                    ideId: st.ideId,
                    debuggee: st.debuggee,
                    breakpointsCount: st.breakpoints.length,
                    breakpoints: st.breakpoints,
                }, null, 2);
            }
            if (args.action === "detach") {
                const res = await cleanupDebugSession(connId);
                return JSON.stringify({
                    connectionId: connId,
                    status: res.hadSession ? "detached" : "no_session",
                    listenerDeleted: res.listenerDeleted,
                });
            }
            if (args.action === "list_breakpoints") {
                const st = debugStates.get(connId.toLowerCase());
                return JSON.stringify({
                    connectionId: connId,
                    breakpoints: st ? st.breakpoints : [],
                }, null, 2);
            }
            if (args.action === "set_breakpoint") {
                if (!args.objectName || !args.line) {
                    return "工具执行失败: set_breakpoint 需要提供 objectName 和 line。";
                }
                const st = await getOrCreateSessionState(connId, args.debuggingMode ?? "user", args.debugUser);
                const scope = args.scope ?? "external";
                const resolved = await resolveDebugSourceUrl(connId, args.objectName, args.objectType);
                const bpInput = args.condition
                    ? [
                        {
                            kind: "line",
                            clientId: st.clientId,
                            uri: { uri: resolved.sourceUrl, range: { start: { line: args.line } } },
                            condition: args.condition,
                        },
                    ]
                    : [`${resolved.sourceUrl}#start=${args.line}`];
                const result = await st.client.debuggerSetBreakpoints(st.mode, st.terminalId, st.ideId, st.clientId, bpInput, st.user, scope);
                const created = (result ?? []).filter((b) => Boolean(b && "id" in b && b.id));
                const rejected = (result ?? []).filter((b) => Boolean(b && "errorMessage" in b && b.errorMessage));
                for (const bp of created)
                    st.breakpoints.push(bp);
                return JSON.stringify({
                    status: created.length > 0 ? "set" : "rejected",
                    objectName: resolved.objectName,
                    objectType: resolved.objectType,
                    line: args.line,
                    sourceUrl: resolved.sourceUrl,
                    breakpoints: created,
                    rejected: rejected.length ? rejected : undefined,
                }, null, 2);
            }
            if (args.action === "delete_breakpoint") {
                const st = debugStates.get(connId.toLowerCase());
                if (!st || st.breakpoints.length === 0) {
                    return JSON.stringify({ status: "no_breakpoints", connectionId: connId });
                }
                const scope = args.scope ?? "external";
                if (args.deleteAll) {
                    let deleted = 0;
                    for (const bp of [...st.breakpoints]) {
                        try {
                            await st.client.debuggerDeleteBreakpoints(bp, st.mode, st.terminalId, st.ideId, st.user, scope);
                            deleted++;
                        }
                        catch {
                            /* ignore individual failure */
                        }
                    }
                    st.breakpoints = [];
                    return JSON.stringify({ status: "deleted_all", deleted });
                }
                let idx = typeof args.index === "number" ? args.index : -1;
                if (idx < 0 && args.breakpointId) {
                    idx = st.breakpoints.findIndex((b) => b.id === args.breakpointId);
                }
                const bp = st.breakpoints[idx];
                if (!bp) {
                    return `工具执行失败: 未找到要删除的断点（请先用 list_breakpoints 确认 index 或 breakpointId）。`;
                }
                await st.client.debuggerDeleteBreakpoints(bp, st.mode, st.terminalId, st.ideId, st.user, scope);
                st.breakpoints.splice(idx, 1);
                return JSON.stringify({ status: "deleted", index: idx, id: bp.id });
            }
            if (args.action === "start_listen") {
                const st = await getOrCreateSessionState(connId, args.debuggingMode ?? "user", args.debugUser);
                if (st.attached) {
                    return JSON.stringify({
                        status: "already_attached",
                        listening: false,
                        attached: true,
                        user: st.user,
                        terminalId: st.terminalId,
                        ideId: st.ideId,
                        debuggee: st.debuggee,
                        stack: await fetchStackSummary(st.client),
                    }, null, 2);
                }
                // 若已有不同用户的后台监听，先清理旧监听再按新用户启动
                if (st.listening && st.listenUser && st.listenUser !== st.user) {
                    try {
                        await st.client.debuggerDeleteListener(st.mode, st.terminalId, st.ideId, st.listenUser);
                    }
                    catch {
                        /* ignore */
                    }
                    st.listening = false;
                    st.listenPromise = undefined;
                }
                const timeoutSeconds = Math.max(5, Math.min(300, Number(args.timeoutSeconds ?? 180)));
                if (st.listening && st.listenPromise) {
                    const remainingSeconds = st.listenExpiresAt ? Math.max(0, Math.round((st.listenExpiresAt - Date.now()) / 1000)) : timeoutSeconds;
                    return JSON.stringify({
                        status: "listening",
                        listening: true,
                        alreadyListening: true,
                        mode: st.mode,
                        user: st.user,
                        remainingSeconds,
                        expiresAt: st.listenExpiresAt ? new Date(st.listenExpiresAt).toISOString() : undefined,
                        terminalId: st.terminalId,
                        ideId: st.ideId,
                        nextStep: "后台监听已在运行，请通知用户在 SAP GUI 或外部接口触发；触发后回复即可调用 status/attach 读取变量。",
                    }, null, 2);
                }
                const p = launchBackgroundListener(st, timeoutSeconds);
                const probe = await Promise.race([
                    p.then((result) => ({ settled: true, result })),
                    sleep(400).then(() => ({ settled: false })),
                ]);
                if (probe.settled) {
                    const r = probe.result;
                    if (r.status === "attached") {
                        return JSON.stringify({
                            status: "attached",
                            listening: false,
                            attached: true,
                            user: st.user,
                            terminalId: st.terminalId,
                            ideId: st.ideId,
                            debuggee: r.debuggee,
                            stack: r.stack,
                        }, null, 2);
                    }
                    return JSON.stringify({
                        status: r.status,
                        listening: false,
                        user: st.user,
                        message: r.message,
                        raw: r.raw,
                        terminalId: st.terminalId,
                        ideId: st.ideId,
                    }, null, 2);
                }
                return JSON.stringify({
                    status: "listening",
                    listening: true,
                    mode: st.mode,
                    user: st.user,
                    timeoutSeconds,
                    remainingSeconds: timeoutSeconds,
                    expiresAt: st.listenExpiresAt ? new Date(st.listenExpiresAt).toISOString() : undefined,
                    terminalId: st.terminalId,
                    ideId: st.ideId,
                    breakpointsCount: st.breakpoints.length,
                    nextStep: `SAP 后台监听已真正挂起（监听用户 ${st.user}，有效期 ${timeoutSeconds} 秒，命中后会自动 attach）。` +
                        "请立刻回复用户去 SAP GUI 或外部接口触发，不要在本轮再调用阻塞的 attach！等用户回复「已触发」后，调用 status 或 attach 即可查看堆栈与变量。",
                }, null, 2);
            }
            if (args.action === "attach") {
                const st = await getOrCreateSessionState(connId, args.debuggingMode ?? "user", args.debugUser);
                if (st.attached) {
                    return JSON.stringify({
                        status: "already_attached",
                        listening: false,
                        attached: true,
                        terminalId: st.terminalId,
                        ideId: st.ideId,
                        debuggee: st.debuggee,
                        stack: await fetchStackSummary(st.client),
                    }, null, 2);
                }
                const timeoutSeconds = Math.max(5, Math.min(300, Number(args.timeoutSeconds ?? 120)));
                const p = st.listening && st.listenPromise ? st.listenPromise : launchBackgroundListener(st, timeoutSeconds);
                const r = await p;
                if (r.status === "attached") {
                    return JSON.stringify({
                        status: "attached",
                        listening: false,
                        attached: true,
                        terminalId: st.terminalId,
                        ideId: st.ideId,
                        debuggee: r.debuggee,
                        stack: r.stack,
                    }, null, 2);
                }
                return JSON.stringify({
                    status: r.status,
                    listening: false,
                    message: r.message,
                    raw: r.raw,
                    terminalId: st.terminalId,
                    ideId: st.ideId,
                }, null, 2);
            }
            return `工具执行失败: 未知操作 ${String(args.action)}`;
        }
        catch (err) {
            return toToolError(err);
        }
    },
};
// ─── 3. abap_debug_control ──────────────────────────────────────────────────
export const debugControlTool = {
    name: "abap_debug_control",
    title: "ABAP Debug Step & Inspect Control",
    debug: true,
    description: "对已挂载的 ABAP 调试会话执行控制与检查：" +
        "snapshot（推荐！一次调用批量抓齐调用栈 + 多个 variableNames + 多个 tableNames，大幅减少轮次与耗时）、" +
        "step（单步 stepInto/stepOver/stepReturn/continue/stepRunToLine/stepJumpToLine）、" +
        "variables（查单个或批量 variableNames / @GLOBALS / 子结构）、table（导出单个或批量 tableNames 内表行，支持 20 行/批加速）、" +
        "stack（查看调用栈）、set_variable（运行时修改变量值，受 SAP S_DEVELOP DEBUG 02 权限控制）、terminate（强杀终止并清理会话）。",
    inputSchema: z.object({
        action: z
            .enum(["snapshot", "step", "variables", "table", "stack", "set_variable", "terminate"])
            .describe("操作类型；需同时看多个变量/内表时优先用 snapshot 一次取回"),
        stepType: z
            .enum(["stepInto", "stepOver", "stepReturn", "continue", "stepRunToLine", "stepJumpToLine"])
            .optional()
            .describe("step 必填：单步类型"),
        targetObject: z.string().optional().describe("stepRunToLine/stepJumpToLine 可选：目标对象名"),
        targetObjectType: objectTypeSchema,
        targetLine: z.number().int().min(1).optional().describe("stepRunToLine/stepJumpToLine 必填：目标行号"),
        variableName: z.string().optional().describe("variables / set_variable 使用的单个变量名（如 LV_SUBRC / SY-SUBRC）"),
        variableNames: z
            .array(z.string())
            .optional()
            .describe("snapshot / variables 批量读取的变量名列表，如 [\"P_GBBS\", \"P_YGB\", \"SY-BATCH\"]（单次 HTTP 批量取）"),
        value: z.string().optional().describe("set_variable 必填：要写入的新值"),
        parentId: z.string().optional().describe("variables 可选：直接按变量 ID 读取（支持 @GLOBALS / @ROOT 或前次返回的 ID）"),
        expandChildren: z.boolean().optional().describe("variables 可选：同时展开结构/对象子字段"),
        tableName: z.string().optional().describe("table 使用的单个内表变量名（如 GT_OUT）"),
        tableNames: z
            .array(z.string())
            .optional()
            .describe("snapshot / table 批量读取的内表变量名列表，如 [\"S_VKORG[]\", \"S_KUNNR[]\", \"GT_OUT\"]"),
        includeStack: z.boolean().optional().describe("snapshot 可选：是否附带调用栈（默认 true）"),
        includeGlobals: z.boolean().optional().describe("snapshot 可选：是否附带全部 @GLOBALS（默认 false，按需开启以节省 token）"),
        startRow: z.number().int().min(1).optional().describe("table / snapshot 可选：起始行号（默认 1）"),
        maxRows: z.number().int().min(1).max(500).optional().describe("variables / table / snapshot 每张表最大返回行数（默认 table=50、snapshot=20，上限 500）"),
        semanticURIs: z.boolean().optional().describe("stack 可选：是否返回语义 URI"),
        connectionId: connectionIdSchema,
    }),
    async execute(args) {
        try {
            const connId = await resolveConnectionId(args.connectionId);
            const st = requireAttachedSession(connId);
            if (args.action === "snapshot") {
                const errors = [];
                const stack = args.includeStack === false ? undefined : await fetchStackSummary(st.client);
                const variables = {};
                const tables = {};
                if (args.includeGlobals) {
                    try {
                        const g = await st.client.debuggerChildVariables(["@GLOBALS"]);
                        for (const v of g?.variables ?? [])
                            variables[String(v.NAME || v.ID)] = v.VALUE;
                    }
                    catch (e) {
                        errors.push(`@GLOBALS: ${sanitizeErrMsg(e, 150)}`);
                    }
                }
                const varList = [
                    ...(args.variableNames ?? []),
                    ...(args.variableName ? [args.variableName] : []),
                ];
                if (varList.length > 0) {
                    const batch = await readVariablesBatch(st.client, varList);
                    Object.assign(variables, batch.values);
                    errors.push(...batch.errors);
                }
                const tblList = [
                    ...(args.tableNames ?? []),
                    ...(args.tableName ? [args.tableName] : []),
                ];
                const startRow = args.startRow ?? 1;
                const maxRows = Math.max(1, Math.min(500, Number(args.maxRows ?? 20)));
                for (const rawTbl of [...new Set(tblList.map((t) => String(t).trim().toUpperCase()).filter(Boolean))]) {
                    try {
                        tables[rawTbl] = await readInternalTable(st.client, rawTbl, startRow, maxRows);
                    }
                    catch (e) {
                        errors.push(`${rawTbl}: ${sanitizeErrMsg(e, 150)}`);
                    }
                }
                return JSON.stringify({
                    ...(stack ? { stack } : {}),
                    variables,
                    tables,
                    ...(errors.length ? { errors } : {}),
                }, null, 2);
            }
            if (args.action === "terminate") {
                const termErr = await terminateActiveDebuggee(st.client);
                const cleanup = await cleanupDebugSession(connId);
                return JSON.stringify({
                    status: "terminated",
                    listenerDeleted: cleanup.listenerDeleted,
                    warning: termErr ?? undefined,
                });
            }
            if (args.action === "stack") {
                const raw = await st.client.debuggerStackTrace(args.semanticURIs === true);
                return JSON.stringify({
                    server: raw.serverName,
                    isRfc: raw.isRfc,
                    isSameSystem: raw.isSameSystem,
                    stack: (raw.stack ?? []).map((s) => ({
                        position: s.stackPosition,
                        type: "stackType" in s ? s.stackType : undefined,
                        program: s.programName,
                        include: s.includeName,
                        line: s.line,
                        eventType: s.eventType,
                        eventName: s.eventName,
                        systemProgram: s.systemProgram,
                        uri: s.uri,
                    })),
                }, null, 2);
            }
            if (args.action === "step") {
                if (!args.stepType)
                    return "工具执行失败: step 需要提供 stepType。";
                const stepMap = {
                    stepInto: "stepInto",
                    stepOver: "stepOver",
                    stepReturn: "stepReturn",
                    continue: "stepContinue",
                    stepRunToLine: "stepRunToLine",
                    stepJumpToLine: "stepJumpToLine",
                };
                const mapped = stepMap[args.stepType];
                try {
                    let stepRes;
                    if (mapped === "stepRunToLine" || mapped === "stepJumpToLine") {
                        if (!args.targetLine) {
                            return `工具执行失败: ${args.stepType} 需要提供 targetLine（以及可选 targetObject）。`;
                        }
                        const objName = args.targetObject || st.debuggee?.PRG_CURR;
                        if (!objName)
                            return `工具执行失败: 无法推导目标程序名，请显式传入 targetObject。`;
                        const resolved = await resolveDebugSourceUrl(connId, objName, args.targetObjectType);
                        stepRes = await st.client.debuggerStep(mapped, `${resolved.sourceUrl}#start=${args.targetLine}`);
                    }
                    else {
                        stepRes = await st.client.debuggerStep(mapped);
                    }
                    return JSON.stringify({
                        status: "stepped",
                        stepType: args.stepType,
                        debuggeeChanged: stepRes?.isDebuggeeChanged,
                        stack: await fetchStackSummary(st.client),
                    }, null, 2);
                }
                catch (err) {
                    const sub = extractErrorSubtype(err);
                    if (sub.toLowerCase().includes("debuggeeended")) {
                        st.attached = false;
                        return JSON.stringify({
                            status: "debuggee_ended",
                            stepType: args.stepType,
                            message: "被调试程序已正常执行结束（调试会话已解除挂载；如需继续调试请重新触发并 attach）。",
                        });
                    }
                    throw err;
                }
            }
            if (args.action === "variables") {
                const maxRows = Math.max(1, Math.min(500, Number(args.maxRows ?? 100)));
                if (Array.isArray(args.variableNames) && args.variableNames.length > 0) {
                    const batch = await readVariablesBatch(st.client, args.variableNames);
                    return JSON.stringify({
                        variables: batch.values,
                        details: batch.details.slice(0, maxRows),
                        ...(batch.errors.length ? { errors: batch.errors } : {}),
                    }, null, 2);
                }
                if (!args.parentId && !args.variableName) {
                    const roots = await st.client.debuggerChildVariables();
                    const list = roots?.variables ?? [];
                    return JSON.stringify({
                        variables: list.slice(0, maxRows),
                        truncated: list.length > maxRows,
                        total: list.length,
                    }, null, 2);
                }
                if (args.parentId === "@GLOBALS" || args.parentId === "@ROOT") {
                    const children = await st.client.debuggerChildVariables([args.parentId]);
                    const list = children?.variables ?? [];
                    return JSON.stringify({
                        parentId: args.parentId,
                        variables: list.slice(0, maxRows),
                        truncated: list.length > maxRows,
                        total: list.length,
                    }, null, 2);
                }
                const targetId = args.parentId ?? String(args.variableName).trim().toUpperCase();
                const vars = normalizeDebugVariables(await st.client.debuggerVariables([targetId]));
                const response = {
                    variables: vars.slice(0, maxRows),
                    ...(vars.length > maxRows ? { truncated: true } : {}),
                };
                if (args.expandChildren) {
                    const children = await st.client.debuggerChildVariables([targetId]);
                    response.children = {
                        hierarchies: (children?.hierarchies ?? []).slice(0, maxRows),
                        variables: (children?.variables ?? []).slice(0, maxRows),
                    };
                }
                return JSON.stringify(response, null, 2);
            }
            if (args.action === "table") {
                if (Array.isArray(args.tableNames) && args.tableNames.length > 0) {
                    const tables = {};
                    const errors = [];
                    const startRow = args.startRow ?? 1;
                    const maxRows = args.maxRows ?? 50;
                    for (const rawTbl of [...new Set(args.tableNames.map((t) => String(t).trim().toUpperCase()).filter(Boolean))]) {
                        try {
                            tables[rawTbl] = await readInternalTable(st.client, rawTbl, startRow, maxRows);
                        }
                        catch (e) {
                            errors.push(`${rawTbl}: ${sanitizeErrMsg(e, 150)}`);
                        }
                    }
                    return JSON.stringify({ tables, ...(errors.length ? { errors } : {}) }, null, 2);
                }
                if (!args.tableName)
                    return "工具执行失败: table 操作需要提供 tableName 或 tableNames。";
                const data = await readInternalTable(st.client, args.tableName, args.startRow ?? 1, args.maxRows ?? 50);
                return JSON.stringify({ tableName: args.tableName.toUpperCase(), ...data }, null, 2);
            }
            if (args.action === "set_variable") {
                if (!args.variableName || args.value === undefined) {
                    return "工具执行失败: set_variable 需要提供 variableName 和 value。";
                }
                const varName = args.variableName.trim().toUpperCase();
                try {
                    const result = await st.client.debuggerSetVariableValue(varName, args.value);
                    return JSON.stringify({
                        status: "updated",
                        variableName: varName,
                        newValue: result || args.value,
                    });
                }
                catch (err) {
                    if (isVariableChangeDenied(err)) {
                        return JSON.stringify({
                            status: "permission_denied",
                            variableName: varName,
                            message: `SAP 拒绝修改变量 ${varName}（当前账号可能缺少 S_DEVELOP DEBUG ACTVT=02 权限，或该变量为只读）。详情: ${sanitizeErrMsg(err)}`,
                        });
                    }
                    throw err;
                }
            }
            return `工具执行失败: 未知操作 ${String(args.action)}`;
        }
        catch (err) {
            return toToolError(err);
        }
    },
};
