/**
 * 连接配置加载：支持多 SAP 系统、${ENV} 环境变量展开（secret manager 友好）
 *
 * 配置文件示例见 connections.example.json
 * 可通过环境变量 ABAP_MCP_CONFIG 指定配置文件路径（历史命名，兼容保留），
 * 默认读取 preset 配置目录 connections.json（<DSH_HOME|~/.dsh>/.agent-presets/sapbuddy/connections.json）
 */
import { readFileSync, existsSync } from "node:fs"
import { resolve } from "node:path"
import { sapbuddyPath } from "./sapbuddy-home.js"

export interface ConnectionConfig {
  /** 连接 ID，工具调用时用 connectionId 指定，如 "dev" */
  id: string
  /** 显示名称（如"开发"/"测试"/"正式"），未配置时回退用 id */
  name?: string
  /** 是否为当前启用（默认）连接：工具省略 connectionId 时用它；无标记则用第一个 */
  active?: boolean
  /** SAP 系统地址，如 https://sap-dev.example.com:443 */
  url: string
  /** SAP 客户端，如 200 */
  client: string
  username: string
  password: string
  /** 登录语言，默认 EN */
  language?: string
  /** 认证方式：basic | oauth（oauth 需配置 oauth 段） */
  authMethod?: "basic" | "oauth"
  /** OAuth2 client credentials（用于 S/4HANA OAuth 场景） */
  oauth?: {
    tokenUrl: string
    clientId: string
    clientSecret: string
    scope?: string
  }
  ssl?: {
    /** 允许自签名证书（内网 SAP 常用），默认 false */
    allowSelfSigned?: boolean
    /** 自定义 CA 证书路径 */
    customCA?: string
  }
  /**
   * SAP 系统时区相对 UTC 的显式偏移，如 "+08:00" / "UTC+8" / "-05:30"。
   * analyze_abap_dumps 的时间窗按此解释系统本地时间；未配置且工具未传 sapTimeZoneOffset 时拒绝猜测（不会用本机/JST 冒充）。
   */
  sapTimeZoneOffset?: string
  /**
   * 安全策略
   * requireDevClient: 默认 true——仅允许在开发类客户端上写操作；设为 false 可显式放行（不推荐）
   * developmentCategories: 视为开发机的 T000.CCCATEGORY 列表，默认 ["C"]（SAP 角色：C=定制/客户开发）
   *   P=生产、T=测试、C=定制(开发)、D=演示、E=培训/教育、S=SAP参考
   */
  security?: {
    readOnly?: boolean
    requireDevClient?: boolean
    developmentCategories?: string[]
  }
  description?: string
}

export interface ServerSecurity {
  /** HTTP 模式下校验 Bearer token（企业网关场景建议启用） */
  apiKey?: string
  /**
   * 只读模式：为 true 时拒绝任何写工具调用（企业治理推荐默认开启）
   * 当前版本仅实现只读工具，默认 true
   */
  readOnly?: boolean
}

export interface ServerConfig {
  connections: ConnectionConfig[]
  security?: ServerSecurity
}

/** 展开 ${ENV_VAR} 占位符 */
function expandEnv(value: string): string {
  return value.replace(/\$\{([A-Za-z0-9_]+)\}/g, (_, name: string) => {
    const env = process.env[name]
    if (env === undefined) {
      throw new Error(`环境变量 ${name} 未设置（配置项引用了 ${value}）`)
    }
    return env
  })
}

function resolveConfigPath(): string {
  if (process.env.ABAP_MCP_CONFIG) return resolve(process.env.ABAP_MCP_CONFIG)
  // 自包含：配置文件位于 DSH preset 目录（~/.dsh/.agent-presets/sapbuddy/）
  const home = resolve(sapbuddyPath("connections.json"))
  if (existsSync(home)) return home
  return home // 缺失时返回该路径，loadConfig 给出明确报错
}

export function loadConfig(): ServerConfig {
  const path = resolveConfigPath()
  if (!existsSync(path)) {
    throw new Error(
      `未找到连接配置文件: ${path}\n` +
        `请复制 connections.example.json 为 connections.json 并填写 SAP 系统信息，` +
        `或用环境变量 ABAP_MCP_CONFIG 指定路径。`
    )
  }
  const raw = JSON.parse(readFileSync(path, "utf-8")) as ServerConfig

  if (!Array.isArray(raw.connections) || raw.connections.length === 0) {
    throw new Error(`配置文件 ${path} 中 connections 为空，至少需要一个 SAP 连接`)
  }

  const connections = raw.connections.map((c) => {
    const id = c.id.toLowerCase()
    return {
      ...c,
      id,
      language: c.language ?? "EN",
      authMethod: c.authMethod ?? "basic",
      username: expandEnv(c.username),
      password: expandEnv(c.password),
      oauth: c.oauth
        ? {
            ...c.oauth,
            clientSecret: expandEnv(c.oauth.clientSecret),
          }
        : undefined,
      apiKey: undefined as never,
    }
  })

  const ids = new Set(connections.map((c) => c.id))
  if (ids.size !== connections.length) {
    throw new Error(`配置文件中有重复的连接 ID: ${[...ids].join(", ")}`)
  }

  return {
    connections,
    security: {
      readOnly: raw.security?.readOnly ?? true,
      apiKey: raw.security?.apiKey !== undefined ? expandEnv(raw.security.apiKey) : undefined,
    },
  }
}

/** 供 tools 获取当前配置（避免每次重新读文件） */
let cached: ServerConfig | undefined
let configOverride: ServerConfig | null = null

/** 测试钩子：注入连接配置，避免测试依赖真实 connections.json（CI 无配置文件） */
export function __setConfigForTest(cfg: ServerConfig | null): void {
  configOverride = cfg
  cached = cfg ?? undefined
}

/** 当前是否使用内存注入配置（如 sapbuddy-mcp 环境变量模式或单测） */
export function hasConfigOverride(): boolean {
  return configOverride !== null
}

/** 只读判定规则（连接级优先，全局兜底，fail-closed） */
export function resolveReadOnly(
  connection?: Pick<ConnectionConfig, "security">,
  globalReadOnly?: boolean
): boolean {
  const perConnection = connection?.security?.readOnly
  if (perConnection !== undefined) return perConnection !== false
  return globalReadOnly !== false
}

/**
 * 按连接 ID / 显示名称 / 唯一客户端号匹配连接配置。
 * 优先级：精确 id（忽略大小写）→ 唯一 name（忽略大小写）→ 唯一 client（1-3 位数字，自动补零）。
 */
export function matchConnection<T extends { id: string; name?: string; client?: string }>(
  connections: readonly T[],
  selector?: string
): T | undefined {
  const raw = String(selector ?? "").trim()
  if (!raw || connections.length === 0) return undefined
  const lower = raw.toLowerCase()
  const byId = connections.find((c) => String(c.id ?? "").toLowerCase() === lower)
  if (byId) return byId
  const byName = connections.filter((c) => String(c.name ?? "").trim().toLowerCase() === lower)
  if (byName.length === 1) return byName[0]
  if (/^\d{1,3}$/.test(raw)) {
    const padded = raw.padStart(3, "0")
    const byClient = connections.filter((c) => String(c.client ?? "").trim().padStart(3, "0") === padded)
    if (byClient.length === 1) return byClient[0]
  }
  return undefined
}

/** 按选择器（ID / 名称 / 唯一客户端号）查找已配置连接 */
export function findConnection(selector: string): ConnectionConfig | undefined {
  return matchConnection(getConfig().connections, selector)
}

/** 仅在内存配置模式下切换默认连接（不写磁盘） */
export function setInMemoryActiveConnection(id: string): boolean {
  if (!configOverride) return false
  const target = matchConnection(configOverride.connections, id)
  if (!target) return false
  configOverride = {
    ...configOverride,
    connections: configOverride.connections.map((c) => ({ ...c, active: c.id === target.id })),
  }
  cached = configOverride
  return true
}

export function getConfig(): ServerConfig {
  if (configOverride) return configOverride
  if (!cached) cached = loadConfig()
  return cached
}

export function reloadConfig(): ServerConfig {
  cached = loadConfig()
  return cached
}

/** 当前启用（默认）连接 ID：显式 active=true 的连接；没有则用第一个。无连接时抛错。 */
export function activeConnectionId(): string {
  const conns = getConfig().connections
  if (conns.length === 0) throw new Error("未配置任何 SAP 连接")
  const active = conns.find((c) => c.active === true)
  return active ? active.id : conns[0].id
}
