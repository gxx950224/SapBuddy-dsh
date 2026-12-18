/** 取本需求当前共享请求号（传入新 requestText 时不复用不同描述的旧请求） */
export declare function getActiveRequest(connId: string, devClass: string, requestText?: string): string | undefined;
/** 记住本需求共享请求号（用户指定或自动新建后调用） */
export declare function setActiveRequest(connId: string, devClass: string, requestNumber: string, requestText?: string): void;
/** 释放某个传输请求后从缓存移除，防止常驻 MCP 进程继续沿用已释放请求 */
export declare function clearActiveRequest(requestNumber: string): void;
/** 新需求开始（用户批准写操作）或取消（拒绝）时重置 */
export declare function resetActiveRequests(): void;
