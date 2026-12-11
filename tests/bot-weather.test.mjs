import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createTestDb, seedUser, sqliteTest } from './fake-d1.mjs';
import {
    base64UrlEncode, pemToDer, getQWeatherToken, lookupCity,
    analyzeWeatherData, formatWeatherMessage, runMorningWeatherCare,
    maybeWeatherAnswer, isWeatherQuery, diagnoseWeatherConfig,
    extractCityFromText, resolveUserCity
} from '../workers/src/bot/bot-weather.js';
import { runScheduled } from '../workers/src/core/maintenance.js';

const integration = sqliteTest;

// 生成一套合法的测试用 Ed25519 私钥/公钥
const testKeyPair = crypto.generateKeyPairSync('ed25519');
const testPrivateKeyPem = testKeyPair.privateKey.export({ type: 'pkcs8', format: 'pem' });

function mockWeatherEnv(overrides = {}) {
    return {
        QWEATHER_KEY_ID: 'test-kid-123',
        QWEATHER_PROJECT_ID: 'test-project-456',
        QWEATHER_PRIVATE_KEY: testPrivateKeyPem,
        QWEATHER_API_HOST: 'devapi.qweather.com',
        ...overrides
    };
}

function mockFetch(responses) {
    const calls = [];
    const impl = async (urlStr, init = {}) => {
        calls.push({ url: urlStr, init });
        for (const [pattern, res] of Object.entries(responses)) {
            if (urlStr.includes(pattern)) {
                return new Response(JSON.stringify(res), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' }
                });
            }
        }
        return new Response('{"code":"404"}', { status: 404 });
    };
    return { impl, calls };
}

test('天气鉴权 - 编码、Ed25519 JWT 签名与 API Key 降级', async () => {
    // 1. base64UrlEncode 与 pemToDer
    const raw = 'Hello World?&=+';
    const b64 = base64UrlEncode(raw);
    assert.ok(!b64.includes('+'));
    assert.ok(!b64.includes('/'));
    assert.ok(!b64.includes('='));

    const der = pemToDer(testPrivateKeyPem);
    assert.ok(der instanceof Uint8Array);
    assert.ok(der.length > 30);

    // 2. Ed25519 JWT 生成与缓存
    const env = mockWeatherEnv();
    const tokenObj = await getQWeatherToken(env);
    assert.equal(tokenObj.type, 'bearer');
    assert.ok(tokenObj.token.startsWith('eyJ'));
    const parts = tokenObj.token.split('.');
    assert.equal(parts.length, 3);

    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    assert.equal(header.alg, 'EdDSA');
    assert.equal(header.kid, 'test-kid-123');

    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    assert.equal(payload.sub, 'test-project-456');

    const cached = await getQWeatherToken(env);
    assert.equal(cached.token, tokenObj.token);

    // 3. 传统 API Key 降级
    const legacyEnv = { QWEATHER_KEY: 'legacy-api-key-32chars' };
    const auth = await getQWeatherToken(legacyEnv);
    assert.equal(auth.type, 'key');
    assert.equal(auth.token, 'legacy-api-key-32chars');
});

test('analyzeWeatherData 精准提取最高温、最低温出现时刻及降雨区间', () => {
    const raw = {
        hourly: [
            { fxTime: '2026-11-11T05:00+08:00', temp: '16', precip: '0.0', text: '多云' },
            { fxTime: '2026-11-11T08:00+08:00', temp: '19', precip: '0.0', text: '阴' },
            { fxTime: '2026-11-11T14:00+08:00', temp: '26', precip: '0.0', text: '多云' },
            { fxTime: '2026-11-11T16:00+08:00', temp: '24', precip: '3.5', text: '中雨' },
            { fxTime: '2026-11-11T18:00+08:00', temp: '22', precip: '1.2', text: '小雨' }
        ],
        daily: [
            { fxDate: '2026-11-11', tempMax: '26', tempMin: '16', textDay: '多云转小雨', uvIndex: '2' }
        ],
        warning: [],
        indices: [{ type: '5', level: '2', category: '弱' }]
    };

    const yesterday = { temp_max: 31, temp_min: 20 }; // 昨天 31℃，今天 26℃，大跌 5℃
    const a = analyzeWeatherData(raw, yesterday);

    assert.equal(a.maxTemp, 26);
    assert.equal(a.maxTime, '14:00');
    assert.equal(a.minTemp, 16);
    assert.equal(a.minTime, '05:00');
    assert.equal(a.hasRain, true);
    assert.match(a.rainSummary, /16:00～18:00/);
    assert.equal(a.diffMax, -5); // 较昨日暴跌 5℃
    assert.equal(a.hasHugeChange, true);
    assert.equal(a.diurnalRange, 10); // 昼夜温差 10℃
    assert.equal(a.hasBigDiurnal, true);
    assert.equal(a.shouldNotify, true);

    const msg = formatWeatherMessage('福州', a, true);
    assert.match(msg, /最高温 26℃ 预计出现在 14:00/);
    assert.match(msg, /最低温 16℃ 预计出现在 05:00/);
    assert.match(msg, /暴跌了 5℃/);
    assert.match(msg, /昼夜温差达 10℃/);
    assert.match(msg, /16:00～18:00.*出门记得备好雨具/);
});

test('8:00 晨报门禁判定：天气平稳舒适时保持静默（shouldNotify = false）', () => {
    const raw = {
        hourly: [
            { fxTime: '2026-11-11T05:00+08:00', temp: '20', precip: '0.0', text: '多云' },
            { fxTime: '2026-11-11T14:00+08:00', temp: '25', precip: '0.0', text: '晴' }
        ],
        daily: [
            { fxDate: '2026-11-11', tempMax: '25', tempMin: '20', textDay: '晴', uvIndex: '2' }
        ],
        warning: [],
        indices: [{ type: '5', level: '2', category: '弱' }]
    };
    // 昨天 24℃，今天 25℃，温差 1℃（< 3℃），昼夜温差 5℃（< 8℃），无雨无预警
    const yesterday = { temp_max: 24, temp_min: 19 };
    const a = analyzeWeatherData(raw, yesterday);

    assert.equal(a.hasRain, false);
    assert.equal(a.hasWarning, false);
    assert.equal(a.hasBigChange, false);
    assert.equal(a.hasBigDiurnal, false);
    assert.equal(a.hasStrongUv, false);
    assert.equal(a.shouldNotify, false, '舒适天气必须保持静默，不发推送');
});

test('isWeatherQuery 准确识别天气意图', () => {
    assert.equal(isWeatherQuery('今天天气怎么样'), true);
    assert.equal(isWeatherQuery('福州会下雨吗'), true);
    assert.equal(isWeatherQuery('外面几度'), true);
    assert.equal(isWeatherQuery('明天冷不冷'), true);
    assert.equal(isWeatherQuery('下午出门要带伞吗'), true);
    assert.equal(isWeatherQuery('今天写完周记'), false);
    assert.equal(isWeatherQuery(''), false);
});

integration('runMorningWeatherCare 在平稳天气下记录数据并保持静默', async () => {
    const db = await createTestDb();
    await seedUser(db, 1);
    await db.prepare(
        "INSERT INTO bot_claw_accounts (user_id, status, bot_token, baseurl, ilink_bot_id, ilink_user_id, cursor, bound_at_ms, is_deleted, outreach_enabled) VALUES (1, 'bound', 'token', 'https://ilink', 'bot', 'user', '', 0, 0, 1)"
    ).run();

    const fetcher = mockFetch({
        '/v2/city/lookup': { code: '200', location: [{ id: '101230101', name: '福州', adm1: '福建省' }] },
        '/weather/24h': { code: '200', hourly: [{ fxTime: '2026-11-11T14:00+08:00', temp: '22', precip: '0.0', text: '多云' }] },
        '/weather/3d': { code: '200', daily: [{ fxDate: '2026-11-11', tempMax: '22', tempMin: '18', textDay: '多云', uvIndex: '2' }] },
        '/weather/warning/now': { code: '200', warning: [] },
        '/indices/1d': { code: '200', daily: [] }
    });

    const env = mockWeatherEnv();
    const res = await runMorningWeatherCare(env, db, fetcher.impl, { nowMs: Date.parse('2026-11-11T08:00:00+08:00') });
    assert.equal(res.checked, 1);
    assert.equal(res.silent, 1);
    assert.equal(res.notified, 0);

    const row = await db.prepare('SELECT * FROM bot_weather_daily WHERE user_id = 1').first();
    assert.equal(row.city, '福州');
    assert.equal(row.notified, 0);
});

integration('runMorningWeatherCare 在降雨或大温差时向微信发送晨报', async () => {
    const db = await createTestDb();
    await seedUser(db, 1);
    await db.prepare(
        "INSERT INTO bot_claw_accounts (user_id, status, bot_token, baseurl, ilink_bot_id, ilink_user_id, cursor, bound_at_ms, is_deleted, outreach_enabled) VALUES (1, 'bound', 'token', 'https://ilink', 'bot', 'user', '', 0, 0, 1)"
    ).run();

    // 昨天记录：最高 30℃
    await db.prepare(
        "INSERT INTO bot_weather_daily (user_id, city, date, temp_max, temp_min, notified) VALUES (1, '福州', '2026-11-10', 30, 20, 0)"
    ).run();

    const fetcher = mockFetch({
        '/v2/city/lookup': { code: '200', location: [{ id: '101230101', name: '福州', adm1: '福建省' }] },
        '/weather/24h': {
            code: '200',
            hourly: [
                { fxTime: '2026-11-11T05:00+08:00', temp: '15', precip: '0.0', text: '阴' },
                { fxTime: '2026-11-11T14:00+08:00', temp: '22', precip: '4.0', text: '中雨' }
            ]
        },
        '/weather/3d': { code: '200', daily: [{ fxDate: '2026-11-11', tempMax: '22', tempMin: '15', textDay: '中雨', uvIndex: '1' }] },
        '/weather/warning/now': { code: '200', warning: [] },
        '/indices/1d': { code: '200', daily: [] },
        '/ilink/bot/sendmessage': { ret: 0 }
    });

    const env = mockWeatherEnv();
    const res = await runMorningWeatherCare(env, db, fetcher.impl, { nowMs: Date.parse('2026-11-11T08:00:00+08:00') });
    assert.equal(res.checked, 1);
    assert.equal(res.notified, 1);

    const turns = await db.prepare('SELECT role, content FROM bot_chat_turns WHERE user_id = 1').all();
    assert.equal(turns.results.length, 1);
    assert.match(turns.results[0].content, /暴跌了 8℃/);
    assert.match(turns.results[0].content, /中雨.*出门记得备好雨具/);

    const row = await db.prepare("SELECT * FROM bot_weather_daily WHERE user_id = 1 AND date = '2026-11-11'").first();
    assert.equal(row.notified, 1);

    // 幂等性验证：同日再次触发，必须静默跳过，绝不重复推送
    const res2 = await runMorningWeatherCare(env, db, fetcher.impl, { nowMs: Date.parse('2026-11-11T08:00:30+08:00') });
    assert.equal(res2.silent, 1, '同日第二次触发应当静默跳过');
    assert.equal(res2.notified, 0, '同日第二次触发不可重复发信');
    const turnsAfter = await db.prepare('SELECT role, content FROM bot_chat_turns WHERE user_id = 1').all();
    assert.equal(turnsAfter.results.length, 1, '聊天记录中依然只有一条推送');
});

integration('runMorningWeatherCare 查重 SQL 异常时安全跳过，绝不发生重复推送', async () => {
    const db = await createTestDb();
    await seedUser(db, 1);
    await db.prepare(
        "INSERT INTO bot_claw_accounts (user_id, status, bot_token, baseurl, ilink_bot_id, ilink_user_id, cursor, bound_at_ms, is_deleted, outreach_enabled) VALUES (1, 'bound', 'token', 'https://ilink', 'bot', 'user', '', 0, 0, 1)"
    ).run();

    const fetcher = mockFetch({
        '/v2/city/lookup': { code: '200', location: [{ id: '101230101', name: '福州', adm1: '福建省' }] },
        '/weather/24h': {
            code: '200',
            hourly: [
                { fxTime: '2026-11-11T14:00+08:00', temp: '22', precip: '5.0', text: '大雨' }
            ]
        },
        '/weather/3d': { code: '200', daily: [{ fxDate: '2026-11-11', tempMax: '22', tempMin: '15', textDay: '大雨', uvIndex: '1' }] },
        '/weather/warning/now': { code: '200', warning: [] },
        '/indices/1d': { code: '200', daily: [] },
        '/ilink/bot/sendmessage': { ret: 0 }
    });

    // 拦截 prepare：模拟查询 bot_weather_daily 发生 D1 偶发故障抛错
    const origPrepare = db.prepare.bind(db);
    db.prepare = (sql) => {
        if (typeof sql === 'string' && sql.includes('SELECT notified FROM bot_weather_daily')) {
            return {
                bind: () => ({
                    first: async () => { throw new Error('D1 Transient DB Error'); }
                })
            };
        }
        return origPrepare(sql);
    };

    const env = mockWeatherEnv();
    const res = await runMorningWeatherCare(env, db, fetcher.impl, { nowMs: Date.parse('2026-11-11T08:00:00+08:00') });
    assert.equal(res.checked, 1, '已检查 1 个用户');
    assert.equal(res.notified, 0, '发生 D1 查重异常时严禁推送发信');
    assert.equal(fetcher.calls.filter((c) => c.url.includes('/ilink/bot/sendmessage')).length, 0, '不可调用微信推送接口');
});

integration('runMorningWeatherCare 接口异常拉取为空时不写入虚假基准数据', async () => {
    const db = await createTestDb();
    await seedUser(db, 1);
    await db.prepare("INSERT INTO bot_claw_accounts (user_id, ilink_bot_id, ilink_user_id, bot_token, baseurl, status, outreach_enabled) VALUES (1, 'bot-1', 'user-wx-1', 'tok-1', 'https://api.test', 'bound', 1)").run();

    // 模拟天气接口返回 404/500，导致拉取为空
    const fetcher = mockFetch({
        '/v2/city/lookup': { code: '200', location: [{ id: '101230101', name: '福州', adm1: '福建省' }] }
        // 没有 24h 和 3d 响应，mockFetch 将返回 404
    });

    const env = mockWeatherEnv();
    const res = await runMorningWeatherCare(env, db, fetcher.impl, { nowMs: Date.parse('2026-11-11T08:00:00+08:00') });
    assert.equal(res.notified, 0);

    // 确认不会在数据库里伪造 20℃/15℃ 的虚假天气记录
    const row = await db.prepare("SELECT * FROM bot_weather_daily WHERE user_id = 1 AND date = '2026-11-11'").first();
    assert.equal(row, null, '接口异常时严禁向数据库写入默认伪造温差');
});

integration('maybeWeatherAnswer 白天随手查天气秒回', async () => {
    const db = await createTestDb();
    await seedUser(db, 1);
    const fetcher = mockFetch({
        '/v2/city/lookup': { code: '200', location: [{ id: '101230101', name: '福州', adm1: '福建省' }] },
        '/weather/24h': { code: '200', hourly: [{ fxTime: '2026-11-11T14:00+08:00', temp: '23', precip: '0.0', text: '多云' }] },
        '/weather/3d': { code: '200', daily: [{ fxDate: '2026-11-11', tempMax: '23', tempMin: '17', textDay: '多云', uvIndex: '2' }] },
        '/weather/warning/now': { code: '200', warning: [] },
        '/indices/1d': { code: '200', daily: [] }
    });

    const env = mockWeatherEnv();
    const reply = await maybeWeatherAnswer(env, db, 1, '今天福州天气怎么样', fetcher.impl);
    assert.match(reply, /【福州天气】今天多云/);
    assert.match(reply, /17～23℃/);
});

test('pemToDer 兼容 32 字节 Raw 裸私钥并成功签发 JWT', async () => {
    const pkcs8Der = testKeyPair.privateKey.export({ type: 'pkcs8', format: 'der' });
    const raw32 = pkcs8Der.subarray(16);
    const raw32B64 = Buffer.from(raw32).toString('base64');
    const env = mockWeatherEnv({ QWEATHER_PRIVATE_KEY: raw32B64 });
    const token = await getQWeatherToken(env, Date.now() + 100000);
    assert.equal(token.type, 'bearer');
    assert.ok(token.token.startsWith('eyJ'));
});

integration('diagnoseWeatherConfig 诊断报告正常评估变量与连通性', async () => {
    const db = await createTestDb();
    await seedUser(db, 1);
    const fetcher = mockFetch({
        '/v2/city/lookup': { code: '200', location: [{ id: '101230101', name: '福州', adm1: '福建省' }] },
        '/weather/24h': { code: '200', hourly: [{ fxTime: '2026-11-11T14:00+08:00', temp: '23', precip: '0.0', text: '多云' }] },
        '/weather/3d': { code: '200', daily: [{ fxDate: '2026-11-11', tempMax: '23', tempMin: '17', textDay: '多云', uvIndex: '2' }] },
        '/weather/warning/now': { code: '200', warning: [] },
        '/indices/1d': { code: '200', daily: [] }
    });
    const env = mockWeatherEnv();
    const report = await diagnoseWeatherConfig(env, db, 1, fetcher.impl);
    assert.match(report, /【和风天气诊断报告】/);
    assert.match(report, /Key ID: 已配置/);
    assert.match(report, /Ed25519 签名: ✅ 签发成功/);
    assert.match(report, /城市解析: ✅ 成功/);
});

test('城市解析 - extractCityFromText 剥除动词前缀并排除通用后缀名词（市区/小区/超市/郊区）', () => {
    // 1. 通用词必须安全返回 null，不误判为城市
    assert.equal(extractCityFromText('今天去市区要不要带伞'), null);
    assert.equal(extractCityFromText('今天小区冷吗'), null);
    assert.equal(extractCityFromText('今天去超市要带伞吗'), null);
    assert.equal(extractCityFromText('去郊区玩冷吗'), null);
    assert.equal(extractCityFromText('社区今天会下雨吗'), null);
    assert.equal(extractCityFromText('景区下雨吗'), null);
    assert.equal(extractCityFromText('回县城冷吗'), null);
    assert.equal(extractCityFromText('盲区会有大雨吗'), null);
    assert.equal(extractCityFromText('今天冷不冷'), null);

    // 2. 真实地名（带前缀动词/时间副词）必须精准剥离前缀
    assert.equal(extractCityFromText('看看闽侯县天气'), '闽侯');
    assert.equal(extractCityFromText('查一下朝阳区天气'), '朝阳');
    assert.equal(extractCityFromText('帮我查下海淀区冷不冷'), '海淀');
    assert.equal(extractCityFromText('明天去昆山市出差'), '昆山');
    assert.equal(extractCityFromText('浦东新区今天下雪吗'), '浦东');
    assert.equal(extractCityFromText('查一下雄安新区天气'), '雄安');
    assert.equal(extractCityFromText('今天去北京出差要不要带伞'), '北京');
    assert.equal(extractCityFromText('三亚热不热'), '三亚');
    assert.equal(extractCityFromText('景德镇下雨吗'), '景德镇');
});

integration('城市解析 - resolveUserCity 遇到通用词回退至常住城市，真实县区精准提取', async () => {
    const db = await createTestDb();
    await seedUser(db, 1);
    await seedUser(db, 2);

    // 默认福州用户：问通用词时绝不产生“今天去市 / 今天小”等废词，回退至默认福州
    assert.equal(await resolveUserCity(db, 1, '今天去市区要不要带伞'), '福州');
    assert.equal(await resolveUserCity(db, 1, '今天小区冷吗'), '福州');
    assert.equal(await resolveUserCity(db, 1, '去超市会下雨吗'), '福州');

    // 问具体区县时精准提取
    assert.equal(await resolveUserCity(db, 1, '看看闽侯县天气'), '闽侯');
    assert.equal(await resolveUserCity(db, 1, '查下朝阳区几度'), '朝阳');

    // 用户 2 档案中有常住地：厦门市思明区
    await db.prepare(
        "INSERT INTO bot_profile (user_id, label, content) VALUES (2, '常住地', '厦门市思明区')"
    ).run();

    // 用户 2 问通用词或无城市提问时，解析为用户的常住地厦门（且剥除思明区）
    assert.equal(await resolveUserCity(db, 2, '今天去市区要不要带伞'), '厦门');
    assert.equal(await resolveUserCity(db, 2, '今天冷吗'), '厦门');
    // 用户 2 问其他城市时依然以具体查询优先
    assert.equal(await resolveUserCity(db, 2, '看看闽侯县天气'), '闽侯');
});

// ── 7处混沌缺陷修复回归验证 ──

test('天气 - [V-04] 明天/后天自然语言天气准确提取对应日期预报，超期提问放行给检索', async () => {
    const { parseWeatherDateTarget, maybeWeatherAnswer } = await import('../workers/src/bot/bot-weather.js');

    assert.deepEqual(parseWeatherDateTarget('今天福州会下雨吗'), { index: 0, label: '今天' });
    assert.deepEqual(parseWeatherDateTarget('明天福州会下雨吗'), { index: 1, label: '明天' });
    assert.deepEqual(parseWeatherDateTarget('后天福州会下雨吗'), { index: 2, label: '后天' });
    assert.deepEqual(parseWeatherDateTarget('明日福州气温'), { index: 1, label: '明天' });
    assert.equal(parseWeatherDateTarget('大后天福州会下雨吗'), null, '超出3天放行');
    assert.equal(parseWeatherDateTarget('下周福州冷不冷'), null, '周维度放行');
    assert.equal(parseWeatherDateTarget('昨天福州下雨了吗'), null, '历史放行');
    assert.equal(parseWeatherDateTarget('未来三天福州天气怎么样'), null, '跨多日范围放行');
    assert.equal(parseWeatherDateTarget('明后天福州会下雨吗'), null, '明后多日放行');
    assert.equal(parseWeatherDateTarget('今明两天福州有雨吗'), null, '今明多日放行');
    assert.equal(parseWeatherDateTarget('近三天福州天气'), null, '近三天放行');
    assert.equal(parseWeatherDateTarget('周末福州天气'), null, '周末放行');

    const env = {
        QWEATHER_KEY: 'test-key',
        QWEATHER_API_HOST: 'devapi.qweather.com'
    };

    const mockFetch = async (url) => {
        const u = String(url);
        if (u.includes('/weather/3d')) {
            return new Response(JSON.stringify({
                code: '200',
                daily: [
                    { fxDate: '2026-11-20', tempMax: '20', tempMin: '15', textDay: '晴', textNight: '晴', uvIndex: '1' },
                    { fxDate: '2026-11-21', tempMax: '25', tempMin: '18', textDay: '大暴雨', textNight: '大暴雨', uvIndex: '1' },
                    { fxDate: '2026-11-22', tempMax: '28', tempMin: '21', textDay: '多云', textNight: '雷阵雨', uvIndex: '2' }
                ]
            }));
        }
        if (u.includes('/weather/24h')) {
            return new Response(JSON.stringify({ code: '200', hourly: [] }));
        }
        if (u.includes('/weather/warning')) {
            return new Response(JSON.stringify({ code: '200', warning: [] }));
        }
        if (u.includes('/indices/1d')) {
            return new Response(JSON.stringify({ code: '200', daily: [] }));
        }
        return new Response(JSON.stringify({ code: '200', location: [{ id: '101230101', name: '福州' }] }));
    };

    const replyToday = await maybeWeatherAnswer(env, null, 1, '今天厦门天气', mockFetch);
    assert.match(replyToday, /【厦门天气】今天晴/);
    assert.match(replyToday, /全天无雨/);

    const replyTomorrow = await maybeWeatherAnswer(env, null, 1, '明天厦门会下雨吗', mockFetch);
    assert.match(replyTomorrow, /【厦门天气】明天大暴雨/);
    assert.match(replyTomorrow, /降雨提醒：预计\s*大暴雨/);

    const replyDayAfter = await maybeWeatherAnswer(env, null, 1, '后天厦门会下雨吗', mockFetch);
    assert.match(replyDayAfter, /【厦门天气】后天多云/);
    assert.match(replyDayAfter, /降雨提醒：预计\s*雷阵雨/, '夜间降水准确识别并告警，不能误报全天无雨');

    const replyFar = await maybeWeatherAnswer(env, null, 1, '大后天厦门会下雨吗', mockFetch);
    assert.equal(replyFar, null, '无法回答的更远日期返回 null 放行给联网检索');

    const replyMulti = await maybeWeatherAnswer(env, null, 1, '未来三天厦门天气', mockFetch);
    assert.equal(replyMulti, null, '跨多天预报返回 null 放行给联网检索');
});

integration('runScheduled 支持 08:00~08:15 滑动窗口容错触发晨报关怀（抗边缘调度抖动）', async () => {
    const db = await createTestDb();
    await seedUser(db, 1);
    await db.prepare(
        "INSERT INTO bot_claw_accounts (user_id, status, bot_token, baseurl, ilink_bot_id, ilink_user_id, cursor, bound_at_ms, is_deleted, outreach_enabled) VALUES (1, 'bound', 'token', 'https://ilink', 'bot', 'user', '', 0, 0, 1)"
    ).run();

    const fetcher = mockFetch({
        '/v2/city/lookup': { code: '200', location: [{ id: '101230101', name: '福州', adm1: '福建省' }] },
        '/weather/24h': {
            code: '200',
            hourly: [
                { fxTime: '2026-11-24T14:00+08:00', temp: '22', precip: '5.0', text: '大雨' }
            ]
        },
        '/weather/3d': { code: '200', daily: [{ fxDate: '2026-11-24', tempMax: '22', tempMin: '15', textDay: '大雨', uvIndex: '1' }] },
        '/weather/warning/now': { code: '200', warning: [] },
        '/indices/1d': { code: '200', daily: [] },
        '/ilink/bot/getupdates': { ret: 0, msgs: [] },
        '/ilink/bot/sendmessage': { ret: 0 }
    });

    const env = mockWeatherEnv({ DB: db });
    // 模拟 08:06 (调度抖动或前置任务耗时穿透分针边界)
    const jitteredMs = Date.parse('2026-11-24T08:06:30+08:00');
    await runScheduled(env, { cron: '* * * * *' }, { nowMs: jitteredMs, fetchImpl: fetcher.impl, budgetMs: 0 }, null);

    const row = await db.prepare("SELECT * FROM bot_weather_daily WHERE user_id = 1 AND date = '2026-11-24'").first();
    assert.ok(row, '在 08:06 触发时依然能够成功执行晨报任务');
    assert.equal(row.notified, 1);
});

test('maybeWeatherAnswer 内存缓存的过期时间不得跨越当日午夜（避免昨日天气缓存污染）', async () => {
    const env = {
        QWEATHER_KEY: 'test-key',
        QWEATHER_API_HOST: 'devapi.qweather.com'
    };
    const mockFetch = async () => new Response(JSON.stringify({
        code: '200',
        location: [{ id: '101230101', name: '福州' }],
        daily: [{ fxDate: '2026-11-24', tempMax: '20', tempMin: '15', textDay: '晴', uvIndex: '1' }],
        hourly: []
    }));

    // 23:50:00 (距离午夜仅剩 10 分钟)
    const lateNightMs = Date.parse('2026-11-24T23:50:00+08:00');
    const reply = await maybeWeatherAnswer(env, null, 1, '今天福州天气', mockFetch, lateNightMs);
    assert.match(reply, /【福州天气】今天晴/);
});

integration('Adversarial: 过期 context_token 导致推送失败时自动剥离重发并清理旧凭据；双失败写 [push:weather] 且不被轮询擦除', async () => {
    const db = await createTestDb();
    await seedUser(db, 1);
    await db.prepare(
        "INSERT INTO bot_claw_accounts (user_id, status, bot_token, baseurl, ilink_bot_id, ilink_user_id, cursor, bound_at_ms, is_deleted, outreach_enabled, last_context_token) VALUES (1, 'bound', 'token', 'https://ilink', 'bot', 'user', '', 0, 0, 1, 'stale-ctx-token')"
    ).run();

    const sentTokens = [];
    const env = mockWeatherEnv({ DB: db });
    const fallbackFetcher = async (url, init) => {
        const u = String(url);
        if (u.includes('/geo/v2/city/lookup')) {
            return new Response(JSON.stringify({ code: '200', location: [{ id: '101230101', name: '福州' }] }));
        }
        if (u.includes('/weather/24h')) {
            return new Response(JSON.stringify({
                code: '200',
                hourly: [{ fxTime: '2026-11-30T08:00+08:00', temp: '11', precip: '0', text: '晴' }, { fxTime: '2026-11-30T14:00+08:00', temp: '23', precip: '0', text: '晴' }]
            }));
        }
        if (u.includes('/weather/3d')) {
            return new Response(JSON.stringify({ code: '200', daily: [{ fxDate: '2026-11-30', tempMax: '23', tempMin: '11', textDay: '晴', uvIndex: '2' }] }));
        }
        if (u.includes('/warning/now')) return new Response(JSON.stringify({ code: '200', warning: [] }));
        if (u.includes('/indices/1d')) return new Response(JSON.stringify({ code: '200', daily: [{ type: '5', level: '2', category: '弱' }] }));
        if (u.includes('/ilink/bot/sendmessage')) {
            const body = JSON.parse(init.body);
            const tok = body.msg.context_token;
            sentTokens.push(tok);
            if (tok) return new Response(JSON.stringify({ ret: -1, errmsg: 'context_token expired' }));
            return new Response(JSON.stringify({ ret: 0 }));
        }
        return new Response(JSON.stringify({ code: '404' }), { status: 404 });
    };

    const res1 = await runMorningWeatherCare(env, db, fallbackFetcher, { nowMs: Date.parse('2026-11-30T08:00:00+08:00') });
    assert.equal(res1.notified, 1, '剥离过期 context_token 重试成功后必须成功送达');
    assert.deepEqual(sentTokens, ['stale-ctx-token', ''], '应先带旧 token、失败后自动剥离重试');

    const acctAfterFallback = await db.prepare('SELECT last_context_token, last_error FROM bot_claw_accounts WHERE user_id = 1').first();
    assert.equal(acctAfterFallback.last_context_token, '', '过期 context_token 必须被清空');
    assert.equal(acctAfterFallback.last_error, '', '降级成功后 last_error 应保持为空');

    // 2) 若剥离后依然全部失败：必须记录 [push:weather] 错误，且不被 markAccountSuccess(轮询成功) 擦掉
    const { markAccountSuccess } = await import('../workers/src/bot/bot-claw.js');
    const failFetcher = async (url, init) => {
        if (String(url).includes('/ilink/bot/sendmessage')) {
            return new Response(JSON.stringify({ ret: -2, errmsg: 'session dead' }));
        }
        return fallbackFetcher(url, init);
    };
    const res2 = await runMorningWeatherCare(env, db, failFetcher, { nowMs: Date.parse('2026-12-01T08:00:00+08:00') });
    assert.equal(res2.failed, 1);
    const acctFailed = await db.prepare('SELECT id, last_error FROM bot_claw_accounts WHERE user_id = 1').first();
    assert.match(acctFailed.last_error, /^\[push:weather\] sendmessage ret=-2/, '推送失败原因必须持久化到 last_error');

    await markAccountSuccess(db, acctFailed.id);
    const acctAfterPoll = await db.prepare('SELECT last_error FROM bot_claw_accounts WHERE id = ?1').bind(acctFailed.id).first();
    assert.match(acctAfterPoll.last_error, /^\[push:weather\]/, '轮询成功不得擦除未解决的 [push:...] 失败记录');
});

