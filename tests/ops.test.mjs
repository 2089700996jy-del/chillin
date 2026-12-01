import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { sqliteTest, createTestDb, seedUser } from './fake-d1.mjs';
import { recordTaskOutcome, cleanupOpsHistory, sanitizeOpsText, recordOpsEvent, checkDataConsistency } from '../workers/src/ops-tasks.js';
import { handleInternalOpsEvent, handleOpsApi, handleHealthCheck, getRuntimeMetadata, evaluateVersionConsistency } from '../workers/src/ops.js';
import { runHourlyMaintenance, runScheduled, CLAW_CRON } from '../workers/src/maintenance.js';
import { pollClawAccounts } from '../workers/src/bot-claw.js';
import { scanAndAudit } from '../workers/src/audit.js';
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
