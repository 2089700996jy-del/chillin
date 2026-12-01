import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { sqliteTest, createTestDb, seedUser } from './fake-d1.mjs';
import { recordTaskOutcome, cleanupOpsHistory, sanitizeOpsText } from '../workers/src/ops-tasks.js';
import { handleInternalOpsEvent, handleOpsApi, getRuntimeMetadata, evaluateVersionConsistency } from '../workers/src/ops.js';
import { runHourlyMaintenance } from '../workers/src/maintenance.js';
import { signOpsPayload } from '../scripts/ops-report.mjs';
import { restoreSqlToD1Parameterized } from '../scripts/staging-restore.mjs';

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

sqliteTest('Ops Staging Restore - 通过参数化绑定无损还原超长 120KB 行与 BLOB（无需切分 SQL）', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const targetDb = new DatabaseSync(':memory:');
    const hugeOutput = 'step-log-'.repeat(14000); // ~126 KB > 100 KB
    const blobBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const sqlText = [
        'PRAGMA defer_foreign_keys=TRUE;',
        'CREATE TABLE agent_steps (id INTEGER PRIMARY KEY, output TEXT);',
        'CREATE TABLE files (id TEXT PRIMARY KEY, data BLOB);',
        `INSERT INTO agent_steps VALUES(1, '${hugeOutput}');`,
        `INSERT INTO files VALUES('f1', X'${blobBytes.toString('hex')}');`
    ].join('\n');

    const seenSqlLengths = [];
    const queryD1 = async (sql, params = []) => {
        seenSqlLengths.push(Buffer.byteLength(sql, 'utf8'));
        const stmt = targetDb.prepare(sql);
        if (/^\s*SELECT\b/i.test(sql)) return stmt.all(...params);
        stmt.run(...params);
        return [];
    };
    const execDdlFile = async (_name, content) => {
        targetDb.exec(content);
    };

    const stats = await restoreSqlToD1Parameterized({ sqlText, queryD1, execDdlFile });
    assert.equal(stats.tables, 2);
    assert.equal(stats.rows, 2);
    // 每条参数化 SQL 语句本身都极短（< 200 字节），绝不触发 SQLITE_TOOBIG
    assert.ok(seenSqlLengths.every((len) => len < 200));

    const stepRow = targetDb.prepare('SELECT output FROM agent_steps WHERE id = 1').get();
    assert.equal(stepRow.output, hugeOutput);
    const fileRow = targetDb.prepare("SELECT hex(data) AS hx FROM files WHERE id = 'f1'").get();
    assert.equal(fileRow.hx, 'FFD8FFE00010');
});
