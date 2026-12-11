import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { sqliteTest, createTestDb, seedUser } from './fake-d1.mjs';
import { recordTaskOutcome, cleanupOpsHistory, sanitizeOpsText, recordOpsEvent, checkDataConsistency } from '../workers/src/ops/ops-tasks.js';
import { handleInternalOpsEvent, handleOpsApi, handleHealthCheck, getRuntimeMetadata, evaluateVersionConsistency } from '../workers/src/ops/ops.js';
import { runHourlyMaintenance, runScheduled, CLAW_CRON } from '../workers/src/core/maintenance.js';
import { pollClawAccounts } from '../workers/src/bot/bot-claw.js';
import { scanAndAudit } from '../workers/src/core/audit.js';
import { signOpsPayload } from '../scripts/ops-report.mjs';

const execFileAsync = promisify(execFile);

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

function makeSignedRequest({ url = 'https://chillin.test/api/internal/ops-events', secret, keyId, deliveryId, timestampSec, payload }) {
    const rawBody = JSON.stringify({ schemaVersion: 1, ...payload });
    const ts = String(timestampSec ?? Math.floor(Date.now() / 1000));
    const id = deliveryId || `deliv-${ts}-${Math.random().toString(16).slice(2, 10)}`;
    const sig = signOpsPayload({ secret, timestamp: ts, deliveryId: id, rawBody });
    return new Request(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Chillin-Event-Timestamp': ts,
            'X-Chillin-Delivery-Id': id,
            'X-Chillin-Signature': sig,
            'X-Chillin-Key-Id': keyId || 'test'
        },
        body: rawBody
    });
}

sqliteTest('Ops Tasks - 高频空轮询不每分钟写 ops_task_runs，按 15 分钟心跳节流', async () => {
    const db = await createTestDb();
    const env = { OPS_HEARTBEAT_INTERVAL_MINUTES: '15' };
    const t0 = Date.parse('2026-11-30T10:00:00Z');

    // 第 0 分钟：首次初始化写一次 state，但不写 ops_task_runs
    const r0 = await recordTaskOutcome(db, env, {
        taskKey: 'bot_claw_poll',
        taskGroup: 'minute_cron',
        displayName: 'ClawBot 长轮询',
        ok: true,
        hasWork: false,
        nowMs: t0
    });
    assert.equal(r0.writtenState, true);
    assert.equal(r0.writtenRun, false);

    // 第 1~14 分钟：空轮询完全跳过 D1 写入
    for (let m = 1; m <= 14; m++) {
        const rm = await recordTaskOutcome(db, env, {
            taskKey: 'bot_claw_poll',
            taskGroup: 'minute_cron',
            displayName: 'ClawBot 长轮询',
            ok: true,
            hasWork: false,
            nowMs: t0 + m * 60 * 1000
        });
        assert.equal(rm.writtenState, false);
        assert.equal(rm.writtenRun, false);
    }

    // 第 15 分钟：更新心跳，依然不产生 ops_task_runs
    const r15 = await recordTaskOutcome(db, env, {
        taskKey: 'bot_claw_poll',
        taskGroup: 'minute_cron',
        displayName: 'ClawBot 长轮询',
        ok: true,
        hasWork: false,
        nowMs: t0 + 15 * 60 * 1000
    });
    assert.equal(r15.writtenState, true);
    assert.equal(r15.writtenRun, false);

    const runs = await db.prepare('SELECT COUNT(*) AS cnt FROM ops_task_runs').first();
    assert.equal(runs.cnt, 0);
});

sqliteTest('Ops Tasks - 连续失败立即记录并按指纹去重，恢复后自动消警', async () => {
    const db = await createTestDb();
    const env = {};
    const t0 = Date.parse('2026-11-30T10:00:00Z');

    await recordTaskOutcome(db, env, {
        taskKey: 'agent_auto_resume',
        taskGroup: 'minute_cron',
        displayName: 'Agent 后台调度',
        ok: false,
        hasWork: true,
        failedCount: 1,
        error: new Error('LLM gateway 502'),
        nowMs: t0
    });
    await recordTaskOutcome(db, env, {
        taskKey: 'agent_auto_resume',
        taskGroup: 'minute_cron',
        displayName: 'Agent 后台调度',
        ok: false,
        hasWork: true,
        failedCount: 1,
        error: new Error('LLM gateway 502'),
        nowMs: t0 + 60 * 1000
    });

    const state = await db.prepare("SELECT * FROM ops_task_state WHERE task_key = 'agent_auto_resume'").first();
    assert.equal(state.status, 'failed');
    assert.equal(state.consecutive_failures, 2);
    assert.equal(state.last_failure_at, new Date(t0 + 60 * 1000).toISOString());

    const events = await db.prepare("SELECT * FROM ops_events WHERE task_key = 'agent_auto_resume'").all();
    assert.equal(events.results.length, 1);
    assert.equal(events.results[0].occurrence_count, 2);
    assert.equal(events.results[0].resolved_at, null);

    // 恢复
    await recordTaskOutcome(db, env, {
        taskKey: 'agent_auto_resume',
        taskGroup: 'minute_cron',
        displayName: 'Agent 后台调度',
        ok: true,
        hasWork: false,
        nowMs: t0 + 120 * 1000
    });
    const stateAfter = await db.prepare("SELECT * FROM ops_task_state WHERE task_key = 'agent_auto_resume'").first();
    assert.equal(stateAfter.status, 'ok');
    assert.equal(stateAfter.consecutive_failures, 0);
    const evAfter = await db.prepare("SELECT resolved_at FROM ops_events WHERE task_key = 'agent_auto_resume'").first();
    assert.ok(evAfter.resolved_at);
});

sqliteTest('Ops Tasks - 每小时维护部分子任务失败时不得标为完全成功', async () => {
    const db = await createTestDb();
    // 破坏 audit_log 表触发其中一个子任务失败，其余子任务正常执行
    await db.prepare('DROP TABLE audit_log').run();
    await runHourlyMaintenance({ DB: db }, { nowMs: Date.parse('2026-11-30T11:13:00Z') });

    const state = await db.prepare("SELECT * FROM ops_task_state WHERE task_key = 'hourly_maintenance'").first();
    assert.equal(state.status, 'degraded');
    const run = await db.prepare("SELECT * FROM ops_task_runs WHERE task_key = 'hourly_maintenance' ORDER BY id DESC LIMIT 1").first();
    assert.equal(run.status, 'partial_failure');
    assert.ok(run.failed_count >= 1);
});

sqliteTest('Ops Events - 严格分源 Secret 隔离、防重放、乱序保护与三元 SHA 一致性', async () => {
    const db = await createTestDb();
    await seedUser(db, 1, 'owner');
    await seedUser(db, 2, 'other');

    const env = {
        CHILLIN_GIT_SHA: SHA_A,
        CHILLIN_DEPLOYED_AT: '2026-11-30T10:00:00Z',
        CHILLIN_ENV: 'production',
        OPS_WEBHOOK_SECRET_QA: 'qa-secret-123',
        OPS_WEBHOOK_SECRET_DEPLOY: 'deploy-secret-456',
        OPS_WEBHOOK_SECRET_DRILL: 'drill-secret-789',
        OPS_WEBHOOK_SECRET_BACKUP: 'backup-secret-000'
    };

    // 1. 越权尝试：用 QA Secret 伪造 worker.deployment.completed 必须被 401 拒绝
    const forgedDeploy = makeSignedRequest({
        secret: env.OPS_WEBHOOK_SECRET_QA,
        keyId: 'qa',
        payload: {
            eventType: 'worker.deployment.completed',
            repository: '2089700996jy-del/chillin',
            runId: '100',
            chillinSha: SHA_A,
            appVersion: '2.5.288',
            conclusion: 'success'
        }
    });
    const forgedRes = await handleInternalOpsEvent(forgedDeploy, env, db);
    assert.equal(forgedRes.status, 401);

    // 2. 合法 QA completed (failure) 先到达，随后滞后的 qa.started 到达不得覆盖 failure
    const qaFailReq = makeSignedRequest({
        secret: env.OPS_WEBHOOK_SECRET_QA,
        keyId: 'qa',
        deliveryId: 'qa-fail-1',
        payload: {
            eventType: 'qa.completed',
            repository: '2089700996jy-del/chillin-test',
            workflow: 'QA',
            runId: '501',
            runAttempt: 1,
            chillinSha: SHA_B,
            conclusion: 'failure',
            summary: 'Smoke test failed'
        }
    });
    assert.equal((await handleInternalOpsEvent(qaFailReq.clone(), env, db)).status, 200);

    const qaLateStart = makeSignedRequest({
        secret: env.OPS_WEBHOOK_SECRET_QA,
        keyId: 'qa',
        deliveryId: 'qa-start-late-1',
        payload: {
            eventType: 'qa.started',
            repository: '2089700996jy-del/chillin-test',
            workflow: 'QA',
            runId: '501',
            runAttempt: 1,
            chillinSha: SHA_B
        }
    });
    assert.equal((await handleInternalOpsEvent(qaLateStart, env, db)).status, 200);
    const qaRow = await db.prepare("SELECT status, conclusion FROM ops_qa_runs WHERE run_id = '501'").first();
    assert.equal(qaRow.status, 'completed');
    assert.equal(qaRow.conclusion, 'failure');

    // 3. 同一 deliveryId 重放返回 duplicate: true 且不重复插库
    const dupRes = await handleInternalOpsEvent(qaFailReq, env, db);
    const dupJson = await dupRes.json();
    assert.equal(dupRes.status, 200);
    assert.equal(dupJson.duplicate, true);

    // 4. 部署事件 + Restore Drill + Backup Verify
    const depReq = makeSignedRequest({
        secret: env.OPS_WEBHOOK_SECRET_DEPLOY,
        keyId: 'deploy',
        payload: {
            eventType: 'worker.deployment.completed',
            repository: '2089700996jy-del/chillin',
            runId: '201',
            chillinSha: SHA_A,
            appVersion: '2.5.288',
            conclusion: 'success'
        }
    });
    assert.equal((await handleInternalOpsEvent(depReq, env, db)).status, 200);

    const drillReq = makeSignedRequest({
        secret: env.OPS_WEBHOOK_SECRET_DRILL,
        keyId: 'drill',
        payload: {
            eventType: 'restore-drill.completed',
            repository: '2089700996jy-del/chillin',
            runId: '301',
            chillinSha: SHA_A,
            conclusion: 'success',
            summary: '模拟数据演练通过'
        }
    });
    assert.equal((await handleInternalOpsEvent(drillReq, env, db)).status, 200);

    // 5. 权限隔离：userId=2 被 403 拒绝，userId=1 读取总览并检出三端 SHA 不一致
    const unauthRes = await handleOpsApi('/api/ops/overview', 'GET', new URL('https://chillin.test/api/ops/overview'), env, db, 2, '2.5.288');
    assert.equal(unauthRes.status, 403);

    const okRes = await handleOpsApi('/api/ops/overview', 'GET', new URL('https://chillin.test/api/ops/overview'), env, db, 1, '2.5.288');
    assert.equal(okRes.status, 200);
    const overview = await okRes.json();
    assert.equal(overview.runtime.gitSha, SHA_A);
    assert.equal(overview.consistency.status, 'mismatch');
    assert.equal(overview.consistency.qaSha, SHA_B);
    assert.equal(overview.consistency.deploySha, SHA_A);
    assert.equal(overview.backups.backupVerify, null);
    assert.equal(overview.backups.restoreDrill.is_simulated, 1);
    assert.equal(overview.backups.stagingRestore.status, 'not_verified');
});

sqliteTest('Ops Runtime & Sanitize - 本地无 SHA 显示 local 且脱敏剥离密钥', () => {
    const localMeta = getRuntimeMetadata({}, '2.5.288');
    assert.equal(localMeta.gitSha, 'local');
    assert.equal(localMeta.shaValid, false);

    const prodMissing = getRuntimeMetadata({ CHILLIN_ENV: 'production' }, '2.5.288');
    assert.equal(prodMissing.gitSha, 'unknown');
    assert.equal(prodMissing.shaValid, false);

    const cleaned = sanitizeOpsText('Authorization: Bearer secret_token_abc ghp_1234567890abcdef');
    assert.doesNotMatch(cleaned, /secret_token_abc|ghp_1234567890abcdef/);
});

sqliteTest('Ops Backup Verify CLI - 未配置上报密钥时本地校验依然正常工作', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'chillin-verify-ops-'));
    try {
        // 用 restore-drill 的最小逻辑构造一个缺少校验的目录或直接跑 verify-backup 对空目录验证参数解析不崩溃
        // 这里验证缺少凭证时 --report-to-ops 不会改变退出码（合法备份包返回 0）
        const sqlContent = 'CREATE TABLE t(id INTEGER);';
        const { createHash } = await import('node:crypto');
        const sha = createHash('sha256').update(sqlContent).digest('hex');
        await fs.writeFile(path.join(tmpDir, 'd1.sql'), sqlContent);
        await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify({
            format: 'chillin-full-backup-v1',
            createdAt: new Date().toISOString(),
            d1: { file: 'd1.sql', size: Buffer.byteLength(sqlContent), sha256: sha },
            r2: { objects: [], totals: { objects: 0, bytes: 0 } }
        }));
        const { stdout } = await execFileAsync(
            process.execPath,
            ['scripts/verify-backup.mjs', tmpDir, '--json', '--report-to-ops'],
            { cwd: path.resolve('.'), env: { ...process.env, CHILLIN_OPS_EVENTS_URL: '', OPS_WEBHOOK_SECRET_BACKUP: '' } }
        );
        const parsed = JSON.parse(stdout);
        assert.equal(parsed.ok, true);
        assert.equal(parsed.opsReport.skipped, true);
    } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
});

sqliteTest('Ops Health & Consistency - 深度健康探针校验 D1+R2，数据一致性巡检发现异常并自动消警', async () => {
    const db = await createTestDb();
    await seedUser(db, 1, 'owner');

    // 1. 深度探针：R2 不可用时返回 503，可用时返回 200
    const badRes = await handleHealthCheck(new URL('https://chillin.test/api/health?deep=1'), {}, db, '2.5.288');
    assert.equal(badRes.status, 503);
    const badJson = await badRes.json();
    assert.equal(badJson.dbOk, true);
    assert.equal(badJson.r2Ok, false);

    const okRes = await handleHealthCheck(
        new URL('https://chillin.test/api/health?deep=1'),
        { MEDIA: { head: async () => null } },
        db,
        '2.5.288'
    );
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.ok, true);
    assert.equal(okJson.r2Ok, true);

    // 2. 数据一致性巡检：正常时无告警；插入异常进度后产生告警；修复后自动消警
    const cleanCheck = await checkDataConsistency(db);
    assert.equal(cleanCheck.ok, true);

    await db.prepare(
        "INSERT INTO reader_progress (user_id, book_key, book_title, chapter_index, scroll_percentage) VALUES (1, 'b1', 'Book', -1, 150)"
    ).run();
    const badCheck = await checkDataConsistency(db);
    assert.equal(badCheck.ok, false);
    assert.equal(badCheck.issues[0].key, 'reader_progress_invalid');

    const ev = await db.prepare("SELECT * FROM ops_events WHERE source = 'consistency' AND resolved_at IS NULL").first();
    assert.ok(ev);

    await db.prepare("UPDATE reader_progress SET chapter_index = 0, scroll_percentage = 50 WHERE book_key = 'b1'").run();
    const fixedCheck = await checkDataConsistency(db);
    assert.equal(fixedCheck.ok, true);
    const evResolved = await db.prepare("SELECT resolved_at FROM ops_events WHERE id = ?1").bind(ev.id).first();
    assert.ok(evResolved.resolved_at);

    // 3. 通用 recordOpsEvent 指纹去重
    await recordOpsEvent(db, { source: 'api', fingerprint: 'api:GET:/x:500', title: '500', summary: 'err1' });
    await recordOpsEvent(db, { source: 'api', fingerprint: 'api:GET:/x:500', title: '500', summary: 'err2' });
    const apiEv = await db.prepare("SELECT occurrence_count, summary FROM ops_events WHERE source = 'api'").first();
    assert.equal(apiEv.occurrence_count, 2);
    assert.equal(apiEv.summary, 'err2');
});

sqliteTest('Ops Cron Optimization - ClawBot 节流刷新、并发重叠防护与多账号公平轮转', async () => {
    const db = await createTestDb();
    await seedUser(db, 1, 'u1');
    await seedUser(db, 2, 'u2');
    await db.prepare(
        "INSERT INTO bot_claw_accounts (id, user_id, status, bot_token, ilink_bot_id, last_poll_at, last_error) VALUES (1, 1, 'bound', 'tok1', 'bot1', '2026-12-01 10:00:00', ''), (2, 2, 'bound', 'tok2', 'bot2', '2026-12-01 10:00:00', '')"
    ).run();

    // 1. 2 分钟后（未到 5 分钟刷新间隔）空轮询：不应重写 bot_claw_accounts
    const t2m = Date.parse('2026-12-01T10:02:00+08:00');
    const orderMinute0 = [];
    const fetchOk = async (_url, init) => {
        const body = JSON.parse(init.body);
        orderMinute0.push(body.get_updates_buf);
        return new Response(JSON.stringify({ ret: 0, msgs: [], get_updates_buf: '' }), { status: 200 });
    };
    const rIdle = await pollClawAccounts({ DB: db, CLAW_STATUS_REFRESH_MINUTES: '5' }, db, fetchOk, { budgetMs: 0, nowMs: t2m });
    assert.equal(rIdle.accounts, 2);
    assert.equal(rIdle.errors, 0);
    const rowAfterIdle = await db.prepare('SELECT last_poll_at FROM bot_claw_accounts WHERE id = 1').first();
    assert.equal(rowAfterIdle.last_poll_at, '2026-12-01 10:00:00');

    // 2. 并发重叠防护：当 account 1 正在长轮询时，下一分钟重叠触发会跳过 account 1
    let releaseFirst;
    let enteredFirst;
    const gate = new Promise((resolve) => { releaseFirst = resolve; });
    const entered = new Promise((resolve) => { enteredFirst = resolve; });
    let externalCallsAcc1 = 0;
    const fetchSlow = async (_url, init) => {
        const auth = init && init.headers && (init.headers.Authorization || init.headers.authorization);
        if (auth === 'Bearer tok1') {
            externalCallsAcc1++;
            enteredFirst();
            await gate;
        }
        return new Response(JSON.stringify({ ret: 0, msgs: [], get_updates_buf: '' }), { status: 200 });
    };
    const p1 = pollClawAccounts({ DB: db }, db, fetchSlow, { budgetMs: 0, nowMs: t2m + 60000 });
    try {
        await entered;
        const p2 = await pollClawAccounts({ DB: db }, db, fetchSlow, { budgetMs: 0, nowMs: t2m + 61000 });
        assert.ok(p2.skippedOverlap >= 1, '重叠触发应跳过正在轮询的账号');
    } finally {
        releaseFirst();
        await p1;
    }
    assert.equal(externalCallsAcc1, 1, '重叠期间不得对同一账号发起重复外部请求');
});

sqliteTest('Ops Cron Optimization - Agent 缺密钥/禁用记为 skipped/disabled，低频维护按 6h/24h 分层与增量审计', async () => {
    const db = await createTestDb();
    await seedUser(db, 1, 'u1');

    // 1. Agent 无 LLM_API_KEY 应记录为 skipped（而非 ok）
    const t0 = Date.parse('2026-12-01T00:13:00Z');
    await runScheduled({ DB: db }, { cron: CLAW_CRON, scheduledTime: t0 }, { budgetMs: 0, nowMs: t0 });
    const agentState = await db.prepare("SELECT status FROM ops_task_state WHERE task_key = 'agent_auto_resume'").first();
    assert.equal(agentState.status, 'skipped');

    // 2. 低频维护分层调度：第 0h 全跑(8项)，第 1h 全跳过(0项)，第 6h 仅跑 6h 组(4项)，第 24h 再全跑(8项)
    const m0 = await runHourlyMaintenance({ DB: db }, { nowMs: t0 });
    assert.equal(m0.executed, 8);
    assert.equal(m0.skipped, 0);

    const m1 = await runHourlyMaintenance({ DB: db }, { nowMs: t0 + 1 * 3600 * 1000 });
    assert.equal(m1.executed, 0);
    assert.equal(m1.skipped, 8);

    const m6 = await runHourlyMaintenance({ DB: db }, { nowMs: t0 + 6 * 3600 * 1000 });
    assert.equal(m6.executed, 4);
    assert.equal(m6.skipped, 4);

    const m24 = await runHourlyMaintenance({ DB: db }, { nowMs: t0 + 24 * 3600 * 1000 });
    assert.equal(m24.executed, 8);
    assert.equal(m24.skipped, 0);

    // 3. 增量 UGC 审计只扫 updated_at >= since 的新记录
    await db.prepare("INSERT INTO notes (id, user_id, title, content, date, updated_at) VALUES (1, 1, 'old', 'ok', '2026-11-01', '2026-11-01 00:00:00'), (2, 1, 'new', '加微信', '2026-12-01', '2026-12-01 12:00:00')").run();
    const inc = await scanAndAudit(db, null, { since: '2026-12-01 00:00:00' });
    assert.equal(inc.scanned, 1);
    assert.equal(inc.quarantined, 1);
});

sqliteTest('Ops Events - 字段校验前置、D1 batch 原子回滚与 delivery_id 载荷校验', async () => {
    const db = await createTestDb();
    const env = {
        CHILLIN_GIT_SHA: SHA_A,
        CHILLIN_ENV: 'production',
        OPS_WEBHOOK_SECRET_QA: 'qa-secret-123'
    };

    // 1. 非法 QA 事件（缺失 chillinSha）返回 400 且绝不占用 delivery_id
    const invalidReq = makeSignedRequest({
        secret: env.OPS_WEBHOOK_SECRET_QA,
        keyId: 'qa',
        deliveryId: 'qa-retry-delivery-1',
        payload: {
            eventType: 'qa.completed',
            repository: '2089700996jy-del/chillin-test',
            runId: '9001',
            chillinSha: 'not-a-sha',
            conclusion: 'success'
        }
    });
    assert.equal((await handleInternalOpsEvent(invalidReq, env, db)).status, 400);
    const leaked = await db.prepare("SELECT * FROM ops_event_deliveries WHERE delivery_id = 'qa-retry-delivery-1'").first();
    assert.equal(leaked, null, '字段校验失败不得写入 ops_event_deliveries');

    // 2. 业务表写入失败（事务原子回滚）后不得遗留 delivery_id，后续合法重试可成功落库
    const validReq = makeSignedRequest({
        secret: env.OPS_WEBHOOK_SECRET_QA,
        keyId: 'qa',
        deliveryId: 'qa-retry-delivery-1',
        payload: {
            eventType: 'qa.completed',
            repository: '2089700996jy-del/chillin-test',
            runId: '9001',
            chillinSha: SHA_A,
            conclusion: 'success',
            passedCount: 10,
            failedCount: 0,
            skippedCount: 0
        }
    });
    const origBatch = db.batch.bind(db);
    let failOnce = true;
    db.batch = async (stmts) => {
        if (failOnce) {
            failOnce = false;
            throw new Error('D1_ERROR: simulated transient write failure');
        }
        return origBatch(stmts);
    };
    await assert.rejects(() => handleInternalOpsEvent(validReq.clone(), env, db), /simulated transient write failure/);
    const afterRollback = await db.prepare("SELECT * FROM ops_event_deliveries WHERE delivery_id = 'qa-retry-delivery-1'").first();
    assert.equal(afterRollback, null, 'batch 失败后不得留下孤儿 delivery_id 阻塞重试');

    const retryRes = await handleInternalOpsEvent(validReq.clone(), env, db);
    assert.equal(retryRes.status, 200);
    const qaRow = await db.prepare("SELECT run_id, conclusion FROM ops_qa_runs WHERE run_id = '9001'").first();
    assert.equal(qaRow.conclusion, 'success');

    // 3. 相同 delivery_id + 相同载荷：幂等返回 duplicate: true，不重复生成业务行
    const dupRes = await handleInternalOpsEvent(validReq.clone(), env, db);
    const dupBody = await dupRes.json();
    assert.equal(dupRes.status, 200);
    assert.equal(dupBody.duplicate, true);
    const qaCount = await db.prepare("SELECT COUNT(*) AS cnt FROM ops_qa_runs WHERE run_id = '9001'").first();
    assert.equal(qaCount.cnt, 1);

    // 4. 相同 delivery_id + 不同载荷：明确 409 拒绝，不得当作正常重复事件
    const tamperedReq = makeSignedRequest({
        secret: env.OPS_WEBHOOK_SECRET_QA,
        keyId: 'qa',
        deliveryId: 'qa-retry-delivery-1',
        payload: {
            eventType: 'qa.completed',
            repository: '2089700996jy-del/chillin-test',
            runId: '9001',
            chillinSha: SHA_A,
            conclusion: 'failure'
        }
    });
    const conflictRes = await handleInternalOpsEvent(tamperedReq, env, db);
    assert.equal(conflictRes.status, 409);
});

sqliteTest('Ops QA Latest - latestRun 与 latestSuccessfulRun 严格分离且不被旧成功覆盖', async () => {
    const db = await createTestDb();
    await seedUser(db, 1, 'owner');
    const env = {
        CHILLIN_GIT_SHA: SHA_B,
        CHILLIN_DEPLOYED_AT: '2026-12-03T02:00:00Z',
        CHILLIN_ENV: 'production',
        OPS_WEBHOOK_SECRET_QA: 'qa-secret-123',
        OPS_WEBHOOK_SECRET_DEPLOY: 'deploy-secret-456'
    };

    // 部署记录已是新 SHA_B
    const depRes = await handleInternalOpsEvent(makeSignedRequest({
        secret: env.OPS_WEBHOOK_SECRET_DEPLOY,
        keyId: 'deploy',
        deliveryId: 'dep-b-001',
        payload: {
            eventType: 'worker.deployment.completed',
            repository: '2089700996jy-del/chillin',
            runId: '700',
            chillinSha: SHA_B,
            appVersion: '2.5.288',
            conclusion: 'success'
        }
    }), env, db);
    assert.equal(depRes.status, 200, '部署事件应写入成功');

    // 1. 旧版 SHA_A 成功，新版 SHA_B started：面板 latestRun 必须是 SHA_B (started)，且一致性不能为 consistent
    assert.equal((await handleInternalOpsEvent(makeSignedRequest({
        secret: env.OPS_WEBHOOK_SECRET_QA,
        keyId: 'qa',
        deliveryId: 'qa-old-ok',
        payload: {
            eventType: 'qa.completed',
            repository: '2089700996jy-del/chillin-test',
            runId: '701',
            chillinSha: SHA_A,
            conclusion: 'success',
            startedAt: '2026-12-03T01:00:00Z',
            completedAt: '2026-12-03T01:05:00Z'
        }
    }), env, db)).status, 200);

    assert.equal((await handleInternalOpsEvent(makeSignedRequest({
        secret: env.OPS_WEBHOOK_SECRET_QA,
        keyId: 'qa',
        deliveryId: 'qa-new-start',
        payload: {
            eventType: 'qa.started',
            repository: '2089700996jy-del/chillin-test',
            runId: '702',
            chillinSha: SHA_B,
            startedAt: '2026-12-03T02:01:00Z'
        }
    }), env, db)).status, 200);

    let ov = await (await handleOpsApi('/api/ops/overview', 'GET', new URL('https://chillin.test/api/ops/overview'), env, db, 1, '2.5.288')).json();
    assert.equal(ov.qa.latestRun.run_id, '702');
    assert.equal(ov.qa.latestRun.status, 'started');
    assert.equal(ov.qa.latestSuccessfulRun.run_id, '701');
    assert.equal(ov.consistency.status, 'warning', '执行中的新 SHA QA 不得被旧成功记录覆盖，也不得标为 consistent');

    // 2. 新版被取消 (cancelled)：不能显示为成功
    await handleInternalOpsEvent(makeSignedRequest({
        secret: env.OPS_WEBHOOK_SECRET_QA,
        keyId: 'qa',
        deliveryId: 'qa-new-cancel',
        payload: {
            eventType: 'qa.completed',
            repository: '2089700996jy-del/chillin-test',
            runId: '702',
            chillinSha: SHA_B,
            conclusion: 'cancelled',
            startedAt: '2026-12-03T02:01:00Z',
            completedAt: '2026-12-03T02:02:00Z'
        }
    }), env, db);
    ov = await (await handleOpsApi('/api/ops/overview', 'GET', new URL('https://chillin.test/api/ops/overview'), env, db, 1, '2.5.288')).json();
    assert.equal(ov.qa.latestRun.conclusion, 'cancelled');
    assert.equal(ov.qa.latestSuccessfulRun.run_id, '701');
    assert.equal(ov.consistency.status, 'warning');

    // 3. 新版失败 (failure)：面板显示失败
    await handleInternalOpsEvent(makeSignedRequest({
        secret: env.OPS_WEBHOOK_SECRET_QA,
        keyId: 'qa',
        deliveryId: 'qa-new-fail',
        payload: {
            eventType: 'qa.completed',
            repository: '2089700996jy-del/chillin-test',
            runId: '703',
            chillinSha: SHA_B,
            conclusion: 'failure',
            startedAt: '2026-12-03T02:05:00Z',
            completedAt: '2026-12-03T02:06:00Z'
        }
    }), env, db);
    ov = await (await handleOpsApi('/api/ops/overview', 'GET', new URL('https://chillin.test/api/ops/overview'), env, db, 1, '2.5.288')).json();
    assert.equal(ov.qa.latestRun.run_id, '703');
    assert.equal(ov.qa.latestRun.conclusion, 'failure');
    assert.equal(ov.consistency.status, 'warning');

    // 4. 新版成功 (success)：面板显示成功且三端一致
    await handleInternalOpsEvent(makeSignedRequest({
        secret: env.OPS_WEBHOOK_SECRET_QA,
        keyId: 'qa',
        deliveryId: 'qa-new-ok',
        payload: {
            eventType: 'qa.completed',
            repository: '2089700996jy-del/chillin-test',
            runId: '704',
            chillinSha: SHA_B,
            conclusion: 'success',
            startedAt: '2026-12-03T02:10:00Z',
            completedAt: '2026-12-03T02:12:00Z'
        }
    }), env, db);
    ov = await (await handleOpsApi('/api/ops/overview', 'GET', new URL('https://chillin.test/api/ops/overview'), env, db, 1, '2.5.288')).json();
    assert.equal(ov.qa.latestRun.run_id, '704');
    assert.equal(ov.qa.latestSuccessfulRun.run_id, '704');
    assert.equal(ov.consistency.status, 'consistent');
});

sqliteTest('Ops ClawBot Poll Lock - 真实 D1 故障或生产缺表严禁无锁并发执行', async () => {
    const db = await createTestDb();
    await seedUser(db, 1, 'u1');
    await db.prepare("INSERT INTO bot_claw_accounts (id, user_id, status, bot_token, baseurl, ilink_bot_id, ilink_user_id) VALUES (1, 1, 'bound', 'T1', 'https://ilinkai.weixin.qq.com', 'b1', 'u1')").run();

    let externalCalls = 0;
    const fetchStub = async () => {
        externalCalls += 1;
        return new Response(JSON.stringify({ ret: 0, msgs: [], get_updates_buf: '' }), { status: 200 });
    };

    // 1. 注入 ops_task_state D1 故障：必须中止该账号本轮轮询，不得降级为无锁执行
    const origPrepare = db.prepare.bind(db);
    db.prepare = (sql) => {
        if (String(sql).includes('INTO ops_task_state') && String(sql).includes('ClawBot Poll Lock')) {
            return {
                bind: () => ({
                    run: async () => { throw new Error('D1_ERROR: database I/O timeout'); }
                })
            };
        }
        return origPrepare(sql);
    };

    const resErr = await pollClawAccounts({ CHILLIN_ENV: 'production' }, db, fetchStub, { budgetMs: 0, nowMs: 1_796_000_000_000 });
    assert.equal(externalCalls, 0, 'D1 获取锁异常时严禁无锁降级并发拉取外部微信接口');
    assert.equal(resErr.lockErrors, 1);
    assert.equal(resErr.errors, 1);

    // 2. 生产环境下缺少 ops_task_state 表同样不得静默无锁降级
    db.prepare = (sql) => {
        if (String(sql).includes('INTO ops_task_state') && String(sql).includes('ClawBot Poll Lock')) {
            return {
                bind: () => ({
                    run: async () => { throw new Error('no such table: ops_task_state'); }
                })
            };
        }
        return origPrepare(sql);
    };
    const resProdMissing = await pollClawAccounts({ CHILLIN_ENV: 'production' }, db, fetchStub, { budgetMs: 0, nowMs: 1_796_000_000_000 });
    assert.equal(externalCalls, 0, '生产环境缺少锁表严禁无锁降级');
    assert.equal(resProdMissing.lockErrors, 1);

    // 3. 仅非生产裁剪测试库缺表时允许兼容降级
    const resDevMissing = await pollClawAccounts({}, db, fetchStub, { budgetMs: 0, nowMs: 1_796_000_000_000 });
    assert.equal(externalCalls, 1, '非生产裁剪测试库缺表可兼容运行');
    assert.equal(resDevMissing.lockErrors, 0);
});

sqliteTest('Ops Alerts - SQLite Trigger 真实中途失败原子回滚、并发告警去重与成功恢复消警', async () => {
    const db = await createTestDb();
    const env = {
        CHILLIN_GIT_SHA: SHA_A,
        CHILLIN_ENV: 'production',
        OPS_WEBHOOK_SECRET_QA: 'qa-secret-123'
    };

    // 1. 挂载真实 SQLite Trigger 拦截 ops_events 插入，验证业务表与 delivery_id 必须一同原子回滚
    db.db.exec(`
        CREATE TRIGGER fail_ops_events_insert BEFORE INSERT ON ops_events
        BEGIN
            SELECT RAISE(ABORT, 'simulated_ops_events_trigger_failure');
        END;
    `);

    const failReq = makeSignedRequest({
        secret: env.OPS_WEBHOOK_SECRET_QA,
        keyId: 'qa',
        deliveryId: 'qa-trigger-fail-001',
        payload: {
            eventType: 'qa.completed',
            repository: '2089700996jy-del/chillin-test',
            runId: '9101',
            chillinSha: SHA_A,
            conclusion: 'failure',
            summary: 'Core E2E failed'
        }
    });

    await assert.rejects(
        () => handleInternalOpsEvent(failReq.clone(), env, db),
        /simulated_ops_events_trigger_failure/,
        '告警写入失败不得静默返回 200'
    );

    assert.equal(
        await db.prepare("SELECT * FROM ops_event_deliveries WHERE delivery_id = 'qa-trigger-fail-001'").first(),
        null,
        'Trigger 中途失败后 ops_event_deliveries 必须回滚'
    );
    assert.equal(
        await db.prepare("SELECT * FROM ops_qa_runs WHERE run_id = '9101'").first(),
        null,
        'Trigger 中途失败后 ops_qa_runs 必须回滚，不得留下无告警的半成品状态'
    );
    assert.equal(
        (await db.prepare("SELECT COUNT(*) AS cnt FROM ops_events").first()).cnt,
        0
    );

    // 2. 移除 Trigger 后用同一 delivery_id 重试：应全部原子落库并生成告警
    db.db.exec('DROP TRIGGER fail_ops_events_insert;');
    const retryRes = await handleInternalOpsEvent(failReq.clone(), env, db);
    assert.equal(retryRes.status, 200);
    assert.equal((await db.prepare("SELECT conclusion FROM ops_qa_runs WHERE run_id = '9101'").first()).conclusion, 'failure');
    let alerts = (await db.prepare("SELECT * FROM ops_events WHERE fingerprint = 'qa:2089700996jy-del/chillin-test:qa:latest' AND resolved_at IS NULL").all()).results;
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].occurrence_count, 1);

    // 3. 并发重复投递同一 delivery_id 与不同 delivery_id 的失败事件：不得产生重复活跃告警
    const diffDeliveryFailReq = (id, runId) => makeSignedRequest({
        secret: env.OPS_WEBHOOK_SECRET_QA,
        keyId: 'qa',
        deliveryId: id,
        payload: {
            eventType: 'qa.completed',
            repository: '2089700996jy-del/chillin-test',
            runId,
            chillinSha: SHA_A,
            conclusion: 'failure',
            summary: 'Concurrent failure'
        }
    });

    const [dupA, dupB, newFail] = await Promise.all([
        handleInternalOpsEvent(failReq.clone(), env, db),
        handleInternalOpsEvent(failReq.clone(), env, db),
        handleInternalOpsEvent(diffDeliveryFailReq('qa-concurrent-fail-002', '9102'), env, db)
    ]);
    assert.equal(dupA.status, 200);
    assert.equal(dupB.status, 200);
    assert.equal(newFail.status, 200);

    alerts = (await db.prepare("SELECT * FROM ops_events WHERE fingerprint = 'qa:2089700996jy-del/chillin-test:qa:latest' AND resolved_at IS NULL").all()).results;
    assert.equal(alerts.length, 1, '并发失败事件不得创建重复活跃告警');
    assert.equal(alerts[0].occurrence_count, 2, '同一 delivery_id 重复投递不累加，不同失败事件正确累加为 2');

    // 4. 同一 delivery_id 不同载荷必须 409 拒绝
    const conflictRes = await handleInternalOpsEvent(diffDeliveryFailReq('qa-trigger-fail-001', '9101'), env, db);
    assert.equal(conflictRes.status, 409);

    // 5. 后续成功事件（包括 Trigger 失败回滚与正常恢复）正确关闭对应告警
    db.db.exec(`
        CREATE TRIGGER fail_ops_events_resolve BEFORE UPDATE ON ops_events
        BEGIN
            SELECT RAISE(ABORT, 'simulated_ops_events_resolve_failure');
        END;
    `);
    const successReq = makeSignedRequest({
        secret: env.OPS_WEBHOOK_SECRET_QA,
        keyId: 'qa',
        deliveryId: 'qa-resolve-ok-003',
        payload: {
            eventType: 'qa.completed',
            repository: '2089700996jy-del/chillin-test',
            runId: '9103',
            chillinSha: SHA_A,
            conclusion: 'success',
            summary: 'Recovered'
        }
    });
    await assert.rejects(() => handleInternalOpsEvent(successReq.clone(), env, db), /simulated_ops_events_resolve_failure/);
    assert.equal(await db.prepare("SELECT * FROM ops_qa_runs WHERE run_id = '9103'").first(), null, '消警失败时业务写入同样必须回滚');

    db.db.exec('DROP TRIGGER fail_ops_events_resolve;');
    assert.equal((await handleInternalOpsEvent(successReq.clone(), env, db)).status, 200);
    const activeAfterResolve = (await db.prepare("SELECT * FROM ops_events WHERE fingerprint = 'qa:2089700996jy-del/chillin-test:qa:latest' AND resolved_at IS NULL").all()).results;
    assert.equal(activeAfterResolve.length, 0, '后续成功事件必须关闭对应告警');
});

sqliteTest('Ops QA Out-of-Order - 乱序完成、运行中屏蔽旧失败、迟到 started 与多 workflow 隔离', async () => {
    const db = await createTestDb();
    await seedUser(db, 1, 'owner');
    const env = {
        CHILLIN_GIT_SHA: SHA_B,
        CHILLIN_ENV: 'production',
        OPS_WEBHOOK_SECRET_QA: 'qa-secret-123'
    };

    const sendQa = (deliveryId, payload) => handleInternalOpsEvent(makeSignedRequest({
        secret: env.OPS_WEBHOOK_SECRET_QA,
        keyId: 'qa',
        deliveryId,
        payload: { repository: '2089700996jy-del/chillin-test', workflow: 'Chillin QA Suite', ...payload }
    }), env, db);

    const fp = 'qa:2089700996jy-del/chillin-test:Chillin QA Suite:latest';

    // 场景 A: A 先启动、B 后启动，B 成功先完成，A 失败后完成 -> 不得因旧 A 失败重建活跃告警
    assert.equal((await sendQa('ooo-a-start-1', { eventType: 'qa.started', runId: '1001', chillinSha: SHA_A, startedAt: '2026-12-03T01:00:00Z' })).status, 200);
    assert.equal((await sendQa('ooo-b-start-1', { eventType: 'qa.started', runId: '1002', chillinSha: SHA_B, startedAt: '2026-12-03T01:01:00Z' })).status, 200);
    assert.equal((await sendQa('ooo-b-ok-1', { eventType: 'qa.completed', runId: '1002', chillinSha: SHA_B, conclusion: 'success', startedAt: '2026-12-03T01:01:00Z', completedAt: '2026-12-03T01:02:00Z' })).status, 200);
    assert.equal((await sendQa('ooo-a-fail-1', { eventType: 'qa.completed', runId: '1001', chillinSha: SHA_A, conclusion: 'failure', startedAt: '2026-12-03T01:00:00Z', completedAt: '2026-12-03T01:03:00Z' })).status, 200);

    let activeAlerts = (await db.prepare('SELECT * FROM ops_events WHERE fingerprint = ?1 AND resolved_at IS NULL').bind(fp).all()).results;
    assert.equal(activeAlerts.length, 0, '场景 A: 新任务 B 已成功，旧任务 A 迟到失败不得创建活跃告警');
    const rowB1 = await db.prepare("SELECT status, conclusion FROM ops_qa_runs WHERE run_id = '1002'").first();
    assert.equal(rowB1.conclusion, 'success');

    // 已完成的 B 收到迟到 qa.started，不能退回 started
    assert.equal((await sendQa('ooo-b-late-start', { eventType: 'qa.started', runId: '1002', chillinSha: SHA_B, startedAt: '2026-12-03T01:01:00Z' })).status, 200);
    const rowB1After = await db.prepare("SELECT status, conclusion FROM ops_qa_runs WHERE run_id = '1002'").first();
    assert.equal(rowB1After.status, 'completed');
    assert.equal(rowB1After.conclusion, 'success');

    // 场景 B: C 先启动、D 后启动，D 失败先完成，C 成功后完成 -> 旧 C 成功不得关闭 D 的失败告警
    assert.equal((await sendQa('ooo-c-start-1', { eventType: 'qa.started', runId: '1003', chillinSha: SHA_A, startedAt: '2026-12-03T02:00:00Z' })).status, 200);
    assert.equal((await sendQa('ooo-d-start-1', { eventType: 'qa.started', runId: '1004', chillinSha: SHA_B, startedAt: '2026-12-03T02:01:00Z' })).status, 200);
    assert.equal((await sendQa('ooo-d-fail-1', { eventType: 'qa.completed', runId: '1004', chillinSha: SHA_B, conclusion: 'failure', startedAt: '2026-12-03T02:01:00Z', completedAt: '2026-12-03T02:02:00Z' })).status, 200);
    assert.equal((await sendQa('ooo-c-ok-1', { eventType: 'qa.completed', runId: '1003', chillinSha: SHA_A, conclusion: 'success', startedAt: '2026-12-03T02:00:00Z', completedAt: '2026-12-03T02:03:00Z' })).status, 200);

    activeAlerts = (await db.prepare('SELECT * FROM ops_events WHERE fingerprint = ?1 AND resolved_at IS NULL').bind(fp).all()).results;
    assert.equal(activeAlerts.length, 1, '场景 B: 旧任务 C 迟到成功不得关闭新任务 D 的失败告警');
    assert.equal(activeAlerts[0].occurrence_count, 1);

    // 场景 C: 新任务 E 正在运行 (started)，旧任务 F 迟到失败 -> 不得创建或累加告警
    assert.equal((await sendQa('ooo-e-start-1', { eventType: 'qa.started', runId: '1005', chillinSha: SHA_B, startedAt: '2026-12-03T03:01:00Z' })).status, 200);
    assert.equal((await sendQa('ooo-f-fail-1', { eventType: 'qa.completed', runId: '1004', runAttempt: 2, chillinSha: SHA_A, conclusion: 'failure', startedAt: '2026-12-03T02:59:00Z', completedAt: '2026-12-03T03:02:00Z' })).status, 200);
    activeAlerts = (await db.prepare('SELECT * FROM ops_events WHERE fingerprint = ?1 AND resolved_at IS NULL').bind(fp).all()).results;
    assert.equal(activeAlerts.length, 1);
    assert.equal(activeAlerts[0].occurrence_count, 1, '新任务 E 运行中时，旧任务迟到失败不得累加告警计数');

    // 不同 workflow 隔离：另一个 workflow 失败与成功不影响 Chillin QA Suite
    const otherWfFp = 'qa:2089700996jy-del/chillin-test:Nightly Full:latest';
    assert.equal((await sendQa('ooo-other-fail', { workflow: 'Nightly Full', eventType: 'qa.completed', runId: '2001', chillinSha: SHA_A, conclusion: 'failure', startedAt: '2026-12-03T03:05:00Z' })).status, 200);
    assert.equal((await db.prepare('SELECT * FROM ops_events WHERE fingerprint = ?1 AND resolved_at IS NULL').bind(otherWfFp).all()).results.length, 1);
    assert.equal((await sendQa('ooo-other-ok', { workflow: 'Nightly Full', eventType: 'qa.completed', runId: '2002', chillinSha: SHA_B, conclusion: 'success', startedAt: '2026-12-03T03:06:00Z' })).status, 200);
    assert.equal((await db.prepare('SELECT * FROM ops_events WHERE fingerprint = ?1 AND resolved_at IS NULL').bind(otherWfFp).all()).results.length, 0);
    // Chillin QA Suite 告警仍然保持活跃（未受 Nightly Full 成功影响）
    assert.equal((await db.prepare('SELECT * FROM ops_events WHERE fingerprint = ?1 AND resolved_at IS NULL').bind(fp).all()).results.length, 1);

    // 新任务 E 最终成功完成 -> 关闭 Chillin QA Suite 活跃告警
    assert.equal((await sendQa('ooo-e-ok-1', { eventType: 'qa.completed', runId: '1005', chillinSha: SHA_B, conclusion: 'success', startedAt: '2026-12-03T03:01:00Z', completedAt: '2026-12-03T03:10:00Z' })).status, 200);
    assert.equal((await db.prepare('SELECT * FROM ops_events WHERE fingerprint = ?1 AND resolved_at IS NULL').bind(fp).all()).results.length, 0, '最新任务 E 成功后应关闭对应活跃告警');

    // 旧版未迁移指纹 (qa:<repo>:latest) 残留活跃告警时，新版最新任务成功应一并关闭
    await db.prepare(`
        INSERT INTO ops_events (source, task_key, severity, fingerprint, title, summary, occurrence_count, first_seen_at, last_seen_at)
        VALUES ('qa', NULL, 'error', 'qa:2089700996jy-del/chillin-test:latest', 'Legacy QA fail', 'old', 1, '2026-12-02T00:00:00Z', '2026-12-02T00:00:00Z')
    `).run();
    assert.equal((await sendQa('ooo-legacy-resolve', { eventType: 'qa.completed', runId: '1006', chillinSha: SHA_B, conclusion: 'success', startedAt: '2026-12-03T03:11:00Z', completedAt: '2026-12-03T03:12:00Z' })).status, 200);
    assert.equal(
        (await db.prepare("SELECT * FROM ops_events WHERE fingerprint = 'qa:2089700996jy-del/chillin-test:latest' AND resolved_at IS NULL").all()).results.length,
        0,
        '新版 QA 成功后必须同时关闭历史旧指纹残留告警'
    );
});

sqliteTest('Ops Report CLI - 本地开发允许未配置密钥但显式标出，GitHub Actions 缺失密钥必须非零失败', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'chillin-ops-report-'));
    const outFile = path.join(tmpDir, 'github_output.txt');
    const scriptPath = path.resolve('scripts/ops-report.mjs');

    // 1. 本地开发：允许缺密钥退出 0，但必须明确输出 UNCONFIGURED
    const localRes = await execFileAsync(process.execPath, [
        scriptPath, '--event-type', 'worker.deployment.completed', '--conclusion', 'success'
    ], {
        env: { ...process.env, GITHUB_ACTIONS: '', CHILLIN_OPS_EVENTS_URL: '', CHILLIN_OPS_WEBHOOK_SECRET: '', GITHUB_OUTPUT: outFile }
    });
    assert.match(localRes.stdout, /UNCONFIGURED \(local dev\)/);
    const localOut = await fs.readFile(outFile, 'utf8');
    assert.match(localOut, /ops_status=unconfigured/);

    // 2. 正式 GitHub Actions：缺失密钥必须非零退出且输出 ::error::
    await fs.writeFile(outFile, '', 'utf8');
    let ciErr = null;
    try {
        await execFileAsync(process.execPath, [
            scriptPath, '--event-type', 'worker.deployment.completed', '--conclusion', 'success'
        ], {
            env: { ...process.env, GITHUB_ACTIONS: 'true', CHILLIN_OPS_EVENTS_URL: '', CHILLIN_OPS_WEBHOOK_SECRET: '', GITHUB_OUTPUT: outFile }
        });
    } catch (err) {
        ciErr = err;
    }
    assert.ok(ciErr && ciErr.code !== 0, 'GitHub Actions 下缺失运维密钥绝不能静默返回 0');
    assert.match(String(ciErr.stderr || ''), /::error::/);
    const ciOut = await fs.readFile(outFile, 'utf8');
    assert.match(ciOut, /ops_status=unconfigured/);
});

sqliteTest('Ops Cron Budget - computeTaskMetricsSummary 聚合 P95 耗时与失败率并透出至 overview', async () => {
    const { computeTaskMetricsSummary } = await import('../workers/src/ops/ops-tasks.js');
    const summary = computeTaskMetricsSummary([
        { task_key: 'bot_reminders', status: 'success', duration_ms: 100 },
        { task_key: 'bot_reminders', status: 'success', duration_ms: 200 },
        { task_key: 'bot_reminders', status: 'failure', duration_ms: 900 },
        { task_key: 'bot_reminders', status: 'success', duration_ms: 150 },
        { task_key: 'agent_auto_resume', status: 'partial_failure', duration_ms: 48000 }
    ]);
    assert.equal(summary.bot_reminders.sampleCount, 4);
    assert.equal(summary.bot_reminders.failureCount, 1);
    assert.equal(summary.bot_reminders.failureRate, 0.25);
    assert.equal(summary.bot_reminders.p95DurationMs, 900);
    assert.equal(summary.bot_reminders.avgDurationMs, 338);
    assert.equal(summary.agent_auto_resume.failureRate, 1);
    assert.equal(summary.agent_auto_resume.p95DurationMs, 48000);

    const db = await createTestDb();
    const env = { OPS_ADMIN_USER_IDS: '1', CHILLIN_GIT_SHA: SHA_A };
    await recordTaskOutcome(db, env, {
        taskKey: 'agent_auto_resume',
        taskGroup: 'minute_cron',
        displayName: 'Agent 后台调度',
        ok: true,
        hasWork: true,
        durationMs: 46000,
        nowMs: Date.now()
    });
    const res = await handleOpsApi('/api/ops/overview', 'GET', new URL('https://example.com/api/ops/overview'), env, db, 1, '2.5.314');
    assert.equal(res.status, 200);
    const body = await res.json();
    const agentTask = body.tasks.find((t) => t.task_key === 'agent_auto_resume');
    assert.ok(agentTask);
    assert.equal(agentTask.p95DurationMs, 46000);
    assert.equal(agentTask.nearTimeout, true, 'P95 >= 45000ms 时应触发 nearTimeout 预警');
});
