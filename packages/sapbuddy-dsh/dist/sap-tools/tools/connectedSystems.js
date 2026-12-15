/** 工具：列出可用 SAP 连接 & 对话内切换默认连接 */
import { z } from "zod";
import { getConfig, activeConnectionId, findConnection, hasConfigOverride, setInMemoryActiveConnection, resolveReadOnly } from "../config.js";
import { getClientCategory, CLIENT_CATEGORY_LABELS, withAllConnMutex, clearConnectionDirty, isConnectionDirty } from "../adtManager.js";
import { activateConnection } from "../connections-store.js";
const PROBE_TIMEOUT_MS = 10_000;
async function probeConnectionGuard(c) {
    let timer;
    try {
        const cat = await Promise.race([
            getClientCategory(c.id),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error("探测超时")), PROBE_TIMEOUT_MS);
            }),
        ]);
        const label = CLIENT_CATEGORY_LABELS[cat] ?? `未知(${cat || "未维护"})`;
        const allow = (c.security?.developmentCategories ?? ["C"]).map((x) => x.toUpperCase());
        return allow.includes(cat) ? `写操作: 允许（${label}）` : `写操作: 拦截（${label}）`;
    }
    catch (e) {
        console.error(`[sapbuddy] 客户端类别查询失败（${c.id}）: ${e instanceof Error ? e.message.slice(0, 120) : e}`);
        return "类别未知（暂不可达/写操作将被拦截）";
    }
    finally {
        if (timer)
            clearTimeout(timer);
    }
}
function formatConnectionLine(c, activeId, guard, globalReadOnly) {
    const auth = c.authMethod === "oauth" ? "OAuth2" : "Basic";
    const readOnly = resolveReadOnly(c, globalReadOnly);
    const roText = readOnly ? "只读模式" : "允许写操作";
    const isActive = c.id === activeId;
    const label = c.name || c.id;
    const idPart = c.id !== label ? ` [${c.id}]` : "";
    return `- ${label}${isActive ? "（当前默认）" : ""}${idPart} ${c.url}  Client: ${c.client}  Auth: ${auth}  ${guard}  ${roText}${c.description ? `  (${c.description})` : ""}`;
}
export const connectedSystemsTool = {
    name: "get_connected_systems",
    title: "Get Connected Systems",
    description: "列出所有已配置的 SAP 系统连接（标明当前默认连接、客户端号、T000 写权限与只读策略）。跨系统操作（如先在 800 查数据/调试再转 100 开发）可直接给工具传 connectionId，或调用 switch_sap_connection 切换默认连接。连接配置被修改后必须先调用本工具。",
    inputSchema: z.object({}),
    async execute() {
        return withAllConnMutex(async () => {
            const config = getConfig();
            if (config.connections.length === 0) {
                return "未配置任何 SAP 连接。请在 connections.json 中配置后再使用。";
            }
            const activeId = activeConnectionId();
            const lines = await Promise.all(config.connections.map(async (c) => {
                const guard = await probeConnectionGuard(c);
                return formatConnectionLine(c, activeId, guard, config.security?.readOnly);
            }));
            clearConnectionDirty();
            const activeConn = config.connections.find((c) => c.id === activeId);
            const activeReadOnly = resolveReadOnly(activeConn, config.security?.readOnly);
            return (`可用 SAP 连接（共 ${config.connections.length} 个）:\n${lines.join("\n")}\n\n` +
                `当前默认连接: ${activeConn?.name || activeId} [${activeId}] (Client ${activeConn?.client ?? ""}) — ` +
                `${activeReadOnly ? "只读模式开启（仅只读/调试工具）" : "允许写操作（受开发客户端守卫约束）"}\n` +
                `跨系统用法: 省略 connectionId 默认访问当前默认连接；可直接传 connectionId（连接 ID / 名称 / 客户端号如 800、100）跨系统调用，或调 switch_sap_connection 切换默认连接。严禁在工具报错时未经用户意图擅自切换系统重试。`);
        });
    },
};
export const switchConnectionTool = {
    name: "switch_sap_connection",
    title: "Switch SAP Connection",
    description: "在对话任务内切换当前默认的 SAP 系统连接（如从 800 正式环境查完数据/调试后，直接切到 100 开发环境改代码），无需手动去设置页切换。切换后自动探测目标系统 T000 写权限并清脏标记。仅在用户明确要求切换系统或跨环境任务流程需要时调用；禁止在普通报错时擅自切换系统。",
    inputSchema: z.object({
        connectionId: z
            .string()
            .describe("目标 SAP 连接（支持连接 ID、显示名称或唯一客户端号，如 \"dev\"、\"开发\"、\"100\"、\"800\"）"),
    }),
    async execute(args) {
        return withAllConnMutex(async () => {
            const config = getConfig();
            if (config.connections.length === 0) {
                return "未配置任何 SAP 连接。请在 connections.json 中配置后再使用。";
            }
            const target = findConnection(args.connectionId);
            if (!target) {
                const available = config.connections
                    .map((c) => `${c.name || c.id} [${c.id}] (Client ${c.client})`)
                    .join("、");
                return `切换失败：未找到匹配的 SAP 连接「${args.connectionId}」。可用连接：${available}。`;
            }
            const prevId = activeConnectionId();
            const alreadyActive = prevId === target.id && !isConnectionDirty();
            if (!alreadyActive) {
                if (hasConfigOverride()) {
                    setInMemoryActiveConnection(target.id);
                }
                else {
                    const res = activateConnection(target.id);
                    if (!res.ok) {
                        return `切换连接失败：${res.error}`;
                    }
                }
            }
            const nextConfig = getConfig();
            const nextConn = nextConfig.connections.find((c) => c.id === target.id) ?? target;
            const guard = await probeConnectionGuard(nextConn);
            clearConnectionDirty();
            const line = formatConnectionLine(nextConn, nextConn.id, guard, nextConfig.security?.readOnly);
            const readOnly = resolveReadOnly(nextConn, nextConfig.security?.readOnly);
            return (`${alreadyActive ? "当前默认连接已是" : "已切换默认 SAP 连接至"}：${nextConn.name || nextConn.id} [${nextConn.id}] (Client ${nextConn.client})\n` +
                `${line}\n` +
                `安全策略: ${readOnly ? "只读模式（仅只读与调试工具）" : "允许写操作（受开发客户端守卫与人工确认约束）"}\n` +
                `后续省略 connectionId 的工具调用将默认访问本系统；如需同时查询其他系统，仍可在工具参数中显式传 connectionId。`);
        });
    },
};
