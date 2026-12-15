/**
 * 工具组：ABAP ADT 调试器（3 个高内聚工具，全系统可用，独立会话连接不阻塞主池）
 * - abap_debug_run     全自动无 GUI 调试（PROG/P、CLAS、通用动态 SUBMIT 驱动、pause 移交交互）
 * - abap_debug_session 断点增删查 + 外部挂载 attach / detach / status
 * - abap_debug_control 单步 / 看变量 / 分页导内表 / 调用栈 / 改变量 / 强杀终止
 */
import { z } from "zod";
import type { DebuggingMode } from "abap-adt-api";
import { type SelectionParamInput } from "./debugHelper.js";
/** 供测试或连接重置清理本地调试状态 */
export declare function cleanupDebugSession(connId: string): Promise<{
    listenerDeleted: boolean;
    hadSession: boolean;
}>;
/** 测试专用：强制清空本地调试状态表（不发网络请求） */
export declare function __resetDebugStatesForTest(): void;
export declare const debugRunTool: {
    name: string;
    title: string;
    debug: boolean;
    description: string;
    inputSchema: z.ZodObject<{
        programName: z.ZodString;
        objectType: z.ZodOptional<z.ZodEnum<{
            FUNC: "FUNC";
            CLAS: "CLAS";
            PROG: "PROG";
            "FUGR/FF": "FUGR/FF";
            "CLAS/OC": "CLAS/OC";
            "PROG/P": "PROG/P";
        }>>;
        breakpoints: z.ZodOptional<z.ZodArray<z.ZodObject<{
            program: z.ZodOptional<z.ZodString>;
            objectType: z.ZodOptional<z.ZodString>;
            line: z.ZodNumber;
            condition: z.ZodOptional<z.ZodString>;
        }, z.core.$strip>>>;
        selectionParams: z.ZodOptional<z.ZodArray<z.ZodObject<{
            name: z.ZodString;
            kind: z.ZodOptional<z.ZodEnum<{
                P: "P";
                S: "S";
            }>>;
            sign: z.ZodOptional<z.ZodEnum<{
                E: "E";
                I: "I";
            }>>;
            option: z.ZodOptional<z.ZodString>;
            low: z.ZodOptional<z.ZodString>;
            high: z.ZodOptional<z.ZodString>;
            value: z.ZodOptional<z.ZodString>;
        }, z.core.$strip>>>;
        variant: z.ZodOptional<z.ZodString>;
        funcParams: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
        runnerProgram: z.ZodOptional<z.ZodString>;
        variables: z.ZodOptional<z.ZodArray<z.ZodString>>;
        captureGlobals: z.ZodOptional<z.ZodBoolean>;
        tables: z.ZodOptional<z.ZodArray<z.ZodString>>;
        maxRows: z.ZodOptional<z.ZodNumber>;
        afterStop: z.ZodOptional<z.ZodEnum<{
            terminate: "terminate";
            continue: "continue";
            pause: "pause";
        }>>;
        timeoutSeconds: z.ZodOptional<z.ZodNumber>;
        connectionId: z.ZodOptional<z.ZodString>;
    }, z.core.$strip>;
    execute(args: {
        programName: string;
        objectType?: "PROG/P" | "PROG" | "CLAS/OC" | "CLAS" | "FUGR/FF" | "FUNC";
        breakpoints?: Array<{
            program?: string;
            objectType?: string;
            line: number;
            condition?: string;
        }>;
        selectionParams?: SelectionParamInput[];
        variant?: string;
        funcParams?: Record<string, unknown>;
        runnerProgram?: string;
        variables?: string[];
        captureGlobals?: boolean;
        tables?: string[];
        maxRows?: number;
        afterStop?: "terminate" | "continue" | "pause";
        timeoutSeconds?: number;
        connectionId?: string;
    }): Promise<string>;
};
export declare const debugSessionTool: {
    name: string;
    title: string;
    debug: boolean;
    description: string;
    inputSchema: z.ZodObject<{
        action: z.ZodEnum<{
            status: "status";
            set_breakpoint: "set_breakpoint";
            delete_breakpoint: "delete_breakpoint";
            list_breakpoints: "list_breakpoints";
            start_listen: "start_listen";
            attach: "attach";
            detach: "detach";
        }>;
        objectName: z.ZodOptional<z.ZodString>;
        objectType: z.ZodOptional<z.ZodString>;
        line: z.ZodOptional<z.ZodNumber>;
        condition: z.ZodOptional<z.ZodString>;
        scope: z.ZodOptional<z.ZodEnum<{
            external: "external";
            debugger: "debugger";
        }>>;
        index: z.ZodOptional<z.ZodNumber>;
        breakpointId: z.ZodOptional<z.ZodString>;
        deleteAll: z.ZodOptional<z.ZodBoolean>;
        debuggingMode: z.ZodOptional<z.ZodEnum<{
            user: "user";
            terminal: "terminal";
        }>>;
        debugUser: z.ZodOptional<z.ZodString>;
        timeoutSeconds: z.ZodOptional<z.ZodNumber>;
        connectionId: z.ZodOptional<z.ZodString>;
    }, z.core.$strip>;
    execute(args: {
        action: "set_breakpoint" | "delete_breakpoint" | "list_breakpoints" | "start_listen" | "attach" | "detach" | "status";
        objectName?: string;
        objectType?: string;
        line?: number;
        condition?: string;
        scope?: "external" | "debugger";
        index?: number;
        breakpointId?: string;
        deleteAll?: boolean;
        debuggingMode?: DebuggingMode;
        debugUser?: string;
        timeoutSeconds?: number;
        connectionId?: string;
    }): Promise<string>;
};
export declare const debugControlTool: {
    name: string;
    title: string;
    debug: boolean;
    description: string;
    inputSchema: z.ZodObject<{
        action: z.ZodEnum<{
            table: "table";
            variables: "variables";
            terminate: "terminate";
            snapshot: "snapshot";
            step: "step";
            stack: "stack";
            set_variable: "set_variable";
        }>;
        stepType: z.ZodOptional<z.ZodEnum<{
            continue: "continue";
            stepInto: "stepInto";
            stepOver: "stepOver";
            stepReturn: "stepReturn";
            stepRunToLine: "stepRunToLine";
            stepJumpToLine: "stepJumpToLine";
        }>>;
        targetObject: z.ZodOptional<z.ZodString>;
        targetObjectType: z.ZodOptional<z.ZodString>;
        targetLine: z.ZodOptional<z.ZodNumber>;
        variableName: z.ZodOptional<z.ZodString>;
        variableNames: z.ZodOptional<z.ZodArray<z.ZodString>>;
        value: z.ZodOptional<z.ZodString>;
        parentId: z.ZodOptional<z.ZodString>;
        expandChildren: z.ZodOptional<z.ZodBoolean>;
        tableName: z.ZodOptional<z.ZodString>;
        tableNames: z.ZodOptional<z.ZodArray<z.ZodString>>;
        includeStack: z.ZodOptional<z.ZodBoolean>;
        includeGlobals: z.ZodOptional<z.ZodBoolean>;
        startRow: z.ZodOptional<z.ZodNumber>;
        maxRows: z.ZodOptional<z.ZodNumber>;
        semanticURIs: z.ZodOptional<z.ZodBoolean>;
        connectionId: z.ZodOptional<z.ZodString>;
    }, z.core.$strip>;
    execute(args: {
        action: "snapshot" | "step" | "variables" | "table" | "stack" | "set_variable" | "terminate";
        stepType?: "stepInto" | "stepOver" | "stepReturn" | "continue" | "stepRunToLine" | "stepJumpToLine";
        targetObject?: string;
        targetObjectType?: string;
        targetLine?: number;
        variableName?: string;
        variableNames?: string[];
        value?: string;
        parentId?: string;
        expandChildren?: boolean;
        tableName?: string;
        tableNames?: string[];
        includeStack?: boolean;
        includeGlobals?: boolean;
        startRow?: number;
        maxRows?: number;
        semanticURIs?: boolean;
        connectionId?: string;
    }): Promise<string>;
};
