import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'sapbuddy-multi-sys-'));
process.env.SAPBUDDY_HOME = home;

const adt = await import('../dist/sap-tools/adtManager.js');
const store = await import('../dist/sap-tools/connections-store.js');
const config = await import('../dist/sap-tools/config.js');
const shared = await import('../dist/sap-tools/tools/shared.js');
const { connectedSystemsTool, switchConnectionTool } = await import('../dist/sap-tools/tools/connectedSystems.js');
const register = await import('../dist/sap-tools/register.js');

const categories = {
    dev: 'C',
    qas: 'T',
    prod: 'P',
};

adt.__setClientFactoryForTest((conf) => ({
    conf: { ...conf },
    stateful: 'stateless',
    async login() {},
    async runQuery() {
        const cat = categories[conf.id] ?? '';
        return { values: [{ MANDT: conf.client, CCCATEGORY: cat }] };
    },
}));

// 初始化 3 套连接（默认 active = prod 800，dev 100 放开写，prod 800 只读）
store.saveConnection({
    id: 'dev',
    name: '开发',
    url: 'https://dev.example:44300',
    client: '100',
    username: 'U',
    password: 'P',
    security: { readOnly: false },
});
store.saveConnection({
    id: 'qas',
    name: '测试',
    url: 'https://qas.example:44300',
    client: '600',
    username: 'U',
    password: 'P',
    security: { readOnly: true },
});
store.saveConnection({
    id: 'prod',
    name: '正式',
    url: 'https://prod.example:44300',
    client: '800',
    username: 'U',
    password: 'P',
    security: { readOnly: true },
});
store.activateConnection('prod');

test('matchConnection / resolveConnectionId 支持跨系统按 ID、名称、客户端号解析', async () => {
    assert.equal(config.activeConnectionId(), 'prod');
    // 省略 connectionId → 默认连接 prod
    assert.equal(await shared.resolveConnectionId(undefined), 'prod');
    // 直接跨系统指定 dev / 开发 / 100，不再报连接范围拦截
    assert.equal(await shared.resolveConnectionId('dev'), 'dev');
    assert.equal(await shared.resolveConnectionId('开发'), 'dev');
    assert.equal(await shared.resolveConnectionId('100'), 'dev');
    assert.equal(await shared.resolveConnectionId('600'), 'qas');
    assert.equal(await shared.resolveConnectionId('正式'), 'prod');
    await assert.rejects(() => shared.resolveConnectionId('999'), /未知的连接/);
});

test('跨系统只读判定与调试审批 key 按连接精准隔离（800 仍只读、100 可写）', () => {
    assert.equal(register.isReadOnly('prod'), true);
    assert.equal(register.isReadOnly('800'), true);
    assert.equal(register.isReadOnly('正式'), true);
    assert.equal(register.isReadOnly('dev'), false);
    assert.equal(register.isReadOnly('100'), false);
    assert.equal(register.isReadOnly('开发'), false);

    assert.equal(register.resolveDebugConnectionKey({ connectionId: '800' }), 'prod');
    assert.equal(register.resolveDebugConnectionKey({ connectionId: '开发' }), 'dev');
});

test('get_connected_systems 列出全部 3 套连接并标记当前默认', async () => {
    const out = await connectedSystemsTool.execute();
    assert.match(out, /共 3 个/);
    assert.match(out, /正式（当前默认）.*Client: 800.*写操作: 拦截（生产）/);
    assert.match(out, /开发.*Client: 100.*写操作: 允许（定制\(客户开发\)）/);
    assert.match(out, /测试.*Client: 600.*写操作: 拦截（测试）/);
    assert.equal(adt.isConnectionDirty(), false);
});

test('switch_sap_connection 可在对话内从 800 直接切到 100 开发并自动清脏', async () => {
    const out = await switchConnectionTool.execute({ connectionId: '100' });
    assert.match(out, /已切换默认 SAP 连接至：开发 \[dev\] \(Client 100\)/);
    assert.match(out, /写操作: 允许（定制\(客户开发\)）/);
    assert.match(out, /允许写操作/);
    assert.equal(config.activeConnectionId(), 'dev');
    assert.equal(adt.isConnectionDirty(), false);

    // 幂等再切一次 100 不重复报错
    const again = await switchConnectionTool.execute({ connectionId: '开发' });
    assert.match(again, /当前默认连接已是：开发 \[dev\]/);

    // 不存在的连接给出明确列表
    const bad = await switchConnectionTool.execute({ connectionId: 'nope' });
    assert.match(bad, /切换失败.*可用连接/);
});
