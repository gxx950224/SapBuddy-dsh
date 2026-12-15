/** 工具注册表：导出全部 41 个工具（直接作为 pi customTools 注册） */
import { z } from "zod";
export interface ToolDef {
    name: string;
    title: string;
    description: string;
    /** zod schema 实例 */
    inputSchema: z.ZodType;
    execute(args: Record<string, unknown>): Promise<string>;
    /** 写操作标记：只读模式下被拒绝 */
    write?: boolean;
    /** 调试操作标记：全系统开放，但需独立的「会话 + 连接 ID」人工确认，与代码写权限隔离 */
    debug?: boolean;
}
export declare const tools: ToolDef[];
