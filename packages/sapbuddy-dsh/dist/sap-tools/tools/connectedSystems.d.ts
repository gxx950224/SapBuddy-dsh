/** 工具：列出可用 SAP 连接 & 对话内切换默认连接 */
import { z } from "zod";
export declare const connectedSystemsTool: {
    name: string;
    title: string;
    description: string;
    inputSchema: z.ZodObject<{}, z.core.$strip>;
    execute(): Promise<string>;
};
export declare const switchConnectionTool: {
    name: string;
    title: string;
    description: string;
    inputSchema: z.ZodObject<{
        connectionId: z.ZodString;
    }, z.core.$strip>;
    execute(args: {
        connectionId: string;
    }): Promise<string>;
};
