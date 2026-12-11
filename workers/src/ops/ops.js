/**
 * Chillin 运维核心模块：
 * 1. 运行时 Git SHA 与部署元数据（env.CHILLIN_GIT_SHA / env.CHILLIN_DEPLOYED_AT）
 * 2. 统一内部事件接收入口 POST /api/internal/ops-events（按来源隔离 Secret + HMAC-SHA256 + 防重放 + 幂等）
 * 3. 鉴权后的运维查询接口 GET /api/ops/overview & GET /api/ops/task-runs
 */
import { jsonResponse, readTextCapped, timingSafeEqualStr } from '../core/security.js';
import { computeTaskMetricsSummary, getHeartbeatIntervalMs, sanitizeOpsText } from './ops-tasks.js';

const MAX_OPS_EVENT_BYTES = 64 * 1024;
const MAX_TIMESTAMP_DRIFT_MS = 5 * 60 * 1000;
const SHA40_RE = /^[0-9a-f]{40}$/i;
const DELIVERY_ID_RE = /^[a-zA-Z0-9._:-]{8,128}$/;

const EVENT_RULES = {
    'qa.started': {
        source: 'qa',
        secretKey: 'OPS_WEBHOOK_SECRET_QA',
        allowedReposEnv: 'OPS_QA_ALLOWED_REPOS',
        defaultRepos: ['2089700996jy-del/chillin-test'],
        requireRepo: true
    },
    'qa.completed': {
        source: 'qa',
        secretKey: 'OPS_WEBHOOK_SECRET_QA',
        allowedReposEnv: 'OPS_QA_ALLOWED_REPOS',
        defaultRepos: ['2089700996jy-del/chillin-test'],
        requireRepo: true
    },
    'worker.deployment.completed': {
        source: 'deploy',
        secretKey: 'OPS_WEBHOOK_SECRET_DEPLOY',
        allowedReposEnv: 'OPS_DEPLOY_ALLOWED_REPOS',
        defaultRepos: ['2089700996jy-del/chillin'],
        requireRepo: true
    },
    'restore-drill.completed': {
        source: 'drill',
        secretKey: 'OPS_WEBHOOK_SECRET_DRILL',
        allowedReposEnv: 'OPS_DRILL_ALLOWED_REPOS',
        defaultRepos: ['2089700996jy-del/chillin'],
        requireRepo: true
    },
    'backup.verify.completed': {
        source: 'backup',
        secretKey: 'OPS_WEBHOOK_SECRET_BACKUP',
        allowedReposEnv: 'OPS_BACKUP_ALLOWED_REPOS',
        defaultRepos: [],
        requireRepo: false
    },
    'staging.restore.completed': {
        source: 'staging',
        secretKey: 'OPS_WEBHOOK_SECRET_STAGING',
        allowedReposEnv: 'OPS_STAGING_ALLOWED_REPOS',
        defaultRepos: ['2089700996jy-del/chillin'],
        requireRepo: false
    }
};

export function isValidGitSha40(sha) {
    return typeof sha === 'string' && SHA40_RE.test(sha.trim());
}

export function getRuntimeMetadata(env, appVersion) {
    const rawSha = env && typeof env.CHILLIN_GIT_SHA === 'string' ? env.CHILLIN_GIT_SHA.trim() : '';
    const rawDeployedAt = env && typeof env.CHILLIN_DEPLOYED_AT === 'string' ? env.CHILLIN_DEPLOYED_AT.trim() : '';
    const isProd = env && (env.CHILLIN_ENV === 'production' || env.NODE_ENV === 'production');
    const shaValid = isValidGitSha40(rawSha);
    const gitSha = shaValid ? rawSha.toLowerCase() : (isProd ? 'unknown' : 'local');
    return {
        appVersion: appVersion || 'unknown',
        gitSha,
        deployedAt: rawDeployedAt || null,
        shaValid,
        isLocal: !shaValid && !isProd
    };
}

export function isOpsAuthorized(userId, env) {
    if (!userId) return false;
    const raw = env && typeof env.OPS_ADMIN_USER_IDS === 'string' ? env.OPS_ADMIN_USER_IDS.trim() : '';
    if (raw) {
        const allowed = new Set(raw.split(',').map((s) => s.trim()).filter(Boolean));
        return allowed.has(String(userId));
    }
    return Number(userId) === 1;
}

async function sha256Hex(text) {
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function hmacSha256Hex(secret, message) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
        'raw',
        enc.encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign']
    );
    const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
    return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

function parseTimestampMs(raw) {
    if (!raw) return NaN;
    const s = String(raw).trim();
    if (/^\d{10}$/.test(s)) return Number(s) * 1000;
    if (/^\d{13}$/.test(s)) return Number(s);
    const parsed = Date.parse(s);
    return Number.isFinite(parsed) ? parsed : NaN;
}

function parseAllowedList(envValue, defaults) {
    if (typeof envValue === 'string' && envValue.trim()) {
        return new Set(envValue.split(',').map((s) => s.trim()).filter(Boolean));
    }
    return new Set(defaults || []);
}

/** 构造三元 SHA 一致性结论（qa / deploy / runtime 必须独立存在且完全一致才算通过） */
export function evaluateVersionConsistency(qaLatest, deployLatest, runtime) {
    const qaSha = qaLatest && qaLatest.chillin_sha ? String(qaLatest.chillin_sha).toLowerCase() : null;
    const deploySha = deployLatest && deployLatest.chillin_sha ? String(deployLatest.chillin_sha).toLowerCase() : null;
    const runtimeSha = runtime && runtime.shaValid ? String(runtime.gitSha).toLowerCase() : null;

    if (!runtimeSha) {
        return {
            status: 'incomplete',
            consistent: false,
            message: `运行时 Git SHA 未配置或无效（当前：${runtime ? runtime.gitSha : 'unknown'}）`,
            qaSha,
            deploySha,
            runtimeSha: runtime ? runtime.gitSha : null
        };
    }
    if (!deploySha || !qaSha) {
        const missing = [!deploySha && 'Worker 部署记录', !qaSha && 'QA 测试记录'].filter(Boolean).join('、');
        return {
            status: 'incomplete',
            consistent: false,
            message: `尚缺少 ${missing}，无法确认三端版本一致`,
            qaSha,
            deploySha,
            runtimeSha
        };
    }
    if (qaSha === deploySha && deploySha === runtimeSha) {
        const qaPassed = qaLatest.status === 'completed' && qaLatest.conclusion === 'success';
        const deployPassed = deployLatest.conclusion === 'success';
        if (!qaPassed || !deployPassed) {
            return {
                status: 'warning',
                consistent: true,
                message: '三端 SHA 一致，但 QA 或部署尚未全部成功',
                qaSha,
                deploySha,
                runtimeSha
            };
        }
        return {
            status: 'consistent',
            consistent: true,
            message: '测试版本、部署版本、运行版本一致',
            qaSha,
            deploySha,
            runtimeSha
        };
    }
    return {
        status: 'mismatch',
        consistent: false,
        message: '三端 SHA 不一致，请核对最新测试、部署与运行实例',
        qaSha,
        deploySha,
        runtimeSha
    };
}

const LATEST_QA_RUN_ORDER_SQL = `
    COALESCE(started_at, received_at) DESC,
    CASE WHEN run_id GLOB '[0-9]*' AND run_id NOT GLOB '*[^0-9]*' THEN CAST(run_id AS INTEGER) ELSE 0 END DESC,
    run_id DESC,
    run_attempt DESC,
    id DESC
`;

function buildOpsAlertStatements(db, { source, taskKey, severity, fingerprint, title, summary, nowIso, resolved = false, qaGuard = null }) {
    if (qaGuard) {
        const { repo, workflow, runId, runAttempt } = qaGuard;
        const legacyFingerprint = `qa:${repo}:latest`;
        const latestRunSubquery = `
            SELECT run_id, run_attempt, status, conclusion
            FROM ops_qa_runs
            WHERE repository = ?1 AND workflow = ?2
            ORDER BY ${LATEST_QA_RUN_ORDER_SQL}
            LIMIT 1
        `;
        if (resolved) {
            return [
                db.prepare(`
                    UPDATE ops_events
                    SET resolved_at = ?5
                    WHERE source = 'qa' AND fingerprint IN (?6, ?7) AND resolved_at IS NULL
                      AND EXISTS (
                          SELECT 1 FROM (${latestRunSubquery}) latest
                          WHERE latest.run_id = ?3 AND latest.run_attempt = ?4
                            AND latest.status = 'completed' AND latest.conclusion = 'success'
                      )
                `).bind(repo, workflow, runId, runAttempt, nowIso, fingerprint, legacyFingerprint)
            ];
        }
        return [
            db.prepare(`
                UPDATE ops_events
                SET occurrence_count = occurrence_count + 1, last_seen_at = ?5, summary = ?6, title = ?7
                WHERE id = (
                    SELECT id FROM ops_events
                    WHERE source = 'qa' AND fingerprint = ?8 AND resolved_at IS NULL
                    ORDER BY id DESC LIMIT 1
                )
                  AND EXISTS (
                      SELECT 1 FROM (${latestRunSubquery}) latest
                      WHERE latest.run_id = ?3 AND latest.run_attempt = ?4
                        AND latest.status = 'completed' AND latest.conclusion != 'success'
                  )
            `).bind(repo, workflow, runId, runAttempt, nowIso, summary, title, fingerprint),
            db.prepare(`
                INSERT INTO ops_events (source, task_key, severity, fingerprint, title, summary, occurrence_count, first_seen_at, last_seen_at)
                SELECT 'qa', NULL, ?5, ?6, ?7, ?8, 1, ?9, ?9
                WHERE NOT EXISTS (
                    SELECT 1 FROM ops_events
                    WHERE source = 'qa' AND fingerprint = ?6 AND resolved_at IS NULL
                )
                  AND EXISTS (
                      SELECT 1 FROM (${latestRunSubquery}) latest
                      WHERE latest.run_id = ?3 AND latest.run_attempt = ?4
                        AND latest.status = 'completed' AND latest.conclusion != 'success'
                  )
            `).bind(repo, workflow, runId, runAttempt, severity, fingerprint, title, summary, nowIso),
            db.prepare(`
                UPDATE ops_events
                SET resolved_at = ?5
                WHERE source = 'qa' AND fingerprint = ?6 AND resolved_at IS NULL
                  AND EXISTS (
                      SELECT 1 FROM (${latestRunSubquery}) latest
                      WHERE latest.run_id = ?3 AND latest.run_attempt = ?4
                        AND latest.status = 'completed' AND latest.conclusion != 'success'
                  )
            `).bind(repo, workflow, runId, runAttempt, nowIso, legacyFingerprint)
        ];
    }

    if (resolved) {
        return [
            db.prepare(
                'UPDATE ops_events SET resolved_at = ?1 WHERE source = ?2 AND fingerprint = ?3 AND resolved_at IS NULL'
            ).bind(nowIso, source, fingerprint)
        ];
    }
    return [
        db.prepare(`
            UPDATE ops_events
            SET occurrence_count = occurrence_count + 1, last_seen_at = ?1, summary = ?2, title = ?3
            WHERE id = (
                SELECT id FROM ops_events
                WHERE source = ?4 AND fingerprint = ?5 AND resolved_at IS NULL
                ORDER BY id DESC LIMIT 1
            )
        `).bind(nowIso, summary, title, source, fingerprint),
        db.prepare(`
            INSERT INTO ops_events (source, task_key, severity, fingerprint, title, summary, occurrence_count, first_seen_at, last_seen_at)
            SELECT ?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7
            WHERE NOT EXISTS (
                SELECT 1 FROM ops_events
                WHERE source = ?1 AND fingerprint = ?4 AND resolved_at IS NULL
            )
        `).bind(source, taskKey || null, severity, fingerprint, title, summary, nowIso)
    ];
}

/**
 * 统一内部运维事件接收端点：POST /api/internal/ops-events
 * 必须挂在普通会话鉴权之前，但无有效签名或来源不合法时直接拒绝。
 */
export async function handleInternalOpsEvent(request, env, db, nowMs = Date.now()) {
    const rawRes = await readTextCapped(request, MAX_OPS_EVENT_BYTES);
    if (!rawRes.ok) return jsonResponse({ error: rawRes.error }, rawRes.status);
    const rawBody = rawRes.text;

    const tsHeader = request.headers.get('X-Chillin-Event-Timestamp');
    const deliveryId = (request.headers.get('X-Chillin-Delivery-Id') || '').trim();
    const sigHeader = (request.headers.get('X-Chillin-Signature') || '').trim();
    const keyIdHeader = (request.headers.get('X-Chillin-Key-Id') || '').trim();

    if (!tsHeader || !DELIVERY_ID_RE.test(deliveryId) || !/^sha256=[0-9a-f]{64}$/i.test(sigHeader)) {
        return jsonResponse({ error: '缺少或格式非法的签名头' }, 401);
    }
    const tsMs = parseTimestampMs(tsHeader);
    if (!Number.isFinite(tsMs) || Math.abs(nowMs - tsMs) > MAX_TIMESTAMP_DRIFT_MS) {
        return jsonResponse({ error: '事件时间戳超出允许窗口' }, 401);
    }

    let payload;
    try {
        payload = JSON.parse(rawBody);
    } catch {
        return jsonResponse({ error: '请求体必须是合法 JSON' }, 400);
    }
    if (!payload || typeof payload !== 'object' || Number(payload.schemaVersion) !== 1) {
        return jsonResponse({ error: '不支持的 schemaVersion' }, 400);
    }

    const eventType = String(payload.eventType || '').trim();
    const rule = EVENT_RULES[eventType];
    if (!rule) {
        return jsonResponse({ error: '不支持的事件类型' }, 403);
    }

    const secret = env && typeof env[rule.secretKey] === 'string' ? env[rule.secretKey].trim() : '';
    if (!secret) {
        return jsonResponse({ error: '该事件源尚未配置验签密钥' }, 503);
    }

    const expectedHex = await hmacSha256Hex(secret, `${tsHeader.trim()}.${deliveryId}.${rawBody}`);
    const providedHex = sigHeader.slice(7).toLowerCase();
    if (!timingSafeEqualStr(expectedHex, providedHex)) {
        return jsonResponse({ error: '签名验证失败' }, 401);
    }

    const repo = sanitizeOpsText(payload.repository || '', 120);
    const workflow = sanitizeOpsText(payload.workflow || '', 120);
    if (rule.requireRepo) {
        const allowedRepos = parseAllowedList(env && env[rule.allowedReposEnv], rule.defaultRepos);
        if (!repo || !allowedRepos.has(repo)) {
            return jsonResponse({ error: '来源仓库不在白名单中' }, 403);
        }
    }

    const nowIso = new Date(nowMs).toISOString();
    const payloadHash = await sha256Hex(rawBody);

    const parseOptionalCount = (val) => {
        if (val === undefined || val === null || val === '') return { ok: true, value: null };
        const n = Number(val);
        if (!Number.isInteger(n) || n < 0) return { ok: false, value: null };
        return { ok: true, value: n };
    };

    let businessStmt = null;
    let alertMeta = null;

    if (eventType === 'qa.started' || eventType === 'qa.completed') {
        const runId = sanitizeOpsText(payload.runId || '', 64);
        const runAttempt = Math.max(1, parseInt(payload.runAttempt || 1, 10) || 1);
        const chillinSha = String(payload.chillinSha || payload.sha || '').trim().toLowerCase();
        if (!runId || !isValidGitSha40(chillinSha)) {
            return jsonResponse({ error: 'QA 事件缺少有效的 runId 或 40 位 chillinSha' }, 400);
        }
        const passed = parseOptionalCount(payload.passedCount);
        const failed = parseOptionalCount(payload.failedCount);
        const skipped = parseOptionalCount(payload.skippedCount);
        if (!passed.ok || !failed.ok || !skipped.ok) {
            return jsonResponse({ error: 'QA 事件的用例计数必须为非负整数' }, 400);
        }
        const qaSha = payload.qaSha ? sanitizeOpsText(payload.qaSha, 40) : null;
        const isCompleted = eventType === 'qa.completed';
        const conclusion = isCompleted ? sanitizeOpsText(payload.conclusion || 'unknown', 32).toLowerCase() : null;
        const summary = sanitizeOpsText(payload.summary || '', 500);
        const runUrl = sanitizeOpsText(payload.runUrl || '', 300);
        const startedAt = payload.startedAt ? sanitizeOpsText(payload.startedAt, 40) : nowIso;
        const completedAt = isCompleted ? sanitizeOpsText(payload.completedAt || nowIso, 40) : null;

        const qaWorkflow = workflow || 'qa';
        businessStmt = db.prepare(`
            INSERT INTO ops_qa_runs (
                delivery_id, repository, workflow, run_id, run_attempt, chillin_sha, qa_sha,
                status, conclusion, passed_count, failed_count, skipped_count, summary, run_url,
                started_at, completed_at, received_at, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?17)
            ON CONFLICT(repository, run_id, run_attempt) DO UPDATE SET
                delivery_id = excluded.delivery_id,
                qa_sha = COALESCE(excluded.qa_sha, ops_qa_runs.qa_sha),
                status = CASE WHEN ops_qa_runs.status = 'completed' THEN 'completed' ELSE excluded.status END,
                conclusion = CASE WHEN ops_qa_runs.status = 'completed' THEN ops_qa_runs.conclusion ELSE excluded.conclusion END,
                passed_count = COALESCE(excluded.passed_count, ops_qa_runs.passed_count),
                failed_count = COALESCE(excluded.failed_count, ops_qa_runs.failed_count),
                skipped_count = COALESCE(excluded.skipped_count, ops_qa_runs.skipped_count),
                summary = CASE WHEN ops_qa_runs.status = 'completed' AND excluded.status = 'started' THEN ops_qa_runs.summary ELSE COALESCE(NULLIF(excluded.summary, ''), ops_qa_runs.summary) END,
                run_url = COALESCE(NULLIF(excluded.run_url, ''), ops_qa_runs.run_url),
                started_at = COALESCE(ops_qa_runs.started_at, excluded.started_at),
                completed_at = COALESCE(ops_qa_runs.completed_at, excluded.completed_at),
                updated_at = excluded.updated_at
            WHERE ops_qa_runs.status != 'completed' OR excluded.status = 'completed'
        `).bind(
            deliveryId, repo, qaWorkflow, runId, runAttempt, chillinSha, qaSha,
            isCompleted ? 'completed' : 'started', conclusion,
            passed.value, failed.value, skipped.value,
            summary, runUrl, startedAt, completedAt, nowIso
        );

        if (isCompleted) {
            alertMeta = {
                source: 'qa',
                severity: 'error',
                fingerprint: `qa:${repo}:${qaWorkflow}:latest`,
                title: `跨仓 QA 测试失败 (${chillinSha.slice(0, 7)})`,
                summary: summary || `结论: ${conclusion}`,
                nowIso,
                resolved: conclusion === 'success',
                qaGuard: { repo, workflow: qaWorkflow, runId, runAttempt }
            };
        }
    } else if (eventType === 'worker.deployment.completed') {
        const runId = sanitizeOpsText(payload.runId || '', 64);
        const runAttempt = Math.max(1, parseInt(payload.runAttempt || 1, 10) || 1);
        const chillinSha = String(payload.chillinSha || payload.sha || '').trim().toLowerCase();
        const appVersion = sanitizeOpsText(payload.appVersion || '', 32);
        const conclusion = sanitizeOpsText(payload.conclusion || 'unknown', 32).toLowerCase();
        if (!runId || !isValidGitSha40(chillinSha) || !appVersion) {
            return jsonResponse({ error: '部署事件缺少 runId / chillinSha / appVersion' }, 400);
        }
        const summary = sanitizeOpsText(payload.summary || '', 500);
        const runUrl = sanitizeOpsText(payload.runUrl || '', 300);
        const startedAt = sanitizeOpsText(payload.startedAt || nowIso, 40);
        const completedAt = sanitizeOpsText(payload.completedAt || nowIso, 40);

        businessStmt = db.prepare(`
            INSERT INTO ops_deployments (
                delivery_id, repository, workflow, run_id, run_attempt, chillin_sha, app_version,
                conclusion, summary, run_url, started_at, completed_at, received_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
            ON CONFLICT(repository, run_id, run_attempt) DO UPDATE SET
                delivery_id = excluded.delivery_id,
                conclusion = excluded.conclusion,
                summary = excluded.summary,
                completed_at = excluded.completed_at,
                received_at = excluded.received_at
        `).bind(
            deliveryId, repo, workflow || 'Deploy Worker', runId, runAttempt,
            chillinSha, appVersion, conclusion, summary, runUrl, startedAt, completedAt, nowIso
        );

        alertMeta = {
            source: 'deploy',
            severity: 'critical',
            fingerprint: `deploy:${repo}:latest`,
            title: `Worker 部署失败 (${chillinSha.slice(0, 7)})`,
            summary: summary || `结论: ${conclusion}`,
            nowIso,
            resolved: conclusion === 'success'
        };
    } else {
        // restore-drill.completed / backup.verify.completed / staging.restore.completed
        const checkType = eventType === 'restore-drill.completed'
            ? 'restore_drill'
            : (eventType === 'staging.restore.completed' ? 'staging_restore' : 'backup_verify');
        const isSimulated = checkType === 'restore_drill' ? 1 : 0;
        const rawConclusion = String(payload.conclusion || payload.status || (payload.ok === true ? 'success' : (payload.ok === false ? 'failure' : ''))).toLowerCase();
        const status = rawConclusion === 'success' ? 'success' : 'failure';
        const summary = sanitizeOpsText(payload.summary || '', 500);
        if (payload.chillinSha && !isValidGitSha40(String(payload.chillinSha))) {
            return jsonResponse({ error: '校验事件的 chillinSha 格式非法' }, 400);
        }

        businessStmt = db.prepare(`
            INSERT INTO ops_backup_checks (
                delivery_id, check_type, status, backup_id, backup_created_at, app_version, chillin_sha,
                repository, workflow, run_id, run_attempt, run_url,
                d1_ok, r2_objects, r2_verified, r2_bytes, sha256_ok, is_complete, is_simulated,
                summary, started_at, completed_at, received_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23)
        `).bind(
            deliveryId,
            checkType,
            status,
            payload.backupId ? sanitizeOpsText(payload.backupId, 120) : null,
            payload.backupCreatedAt ? sanitizeOpsText(payload.backupCreatedAt, 40) : null,
            payload.appVersion ? sanitizeOpsText(payload.appVersion, 32) : null,
            payload.chillinSha ? sanitizeOpsText(payload.chillinSha, 40).toLowerCase() : null,
            repo || null,
            workflow || null,
            payload.runId ? sanitizeOpsText(payload.runId, 64) : null,
            payload.runAttempt ? (parseInt(payload.runAttempt, 10) || 1) : null,
            payload.runUrl ? sanitizeOpsText(payload.runUrl, 300) : null,
            payload.d1Ok === undefined || payload.d1Ok === null ? null : (payload.d1Ok ? 1 : 0),
            payload.r2Objects ?? null,
            payload.r2Verified ?? null,
            payload.r2Bytes ?? null,
            payload.sha256Ok === undefined || payload.sha256Ok === null ? null : (payload.sha256Ok ? 1 : 0),
            payload.isComplete === undefined || payload.isComplete === null ? null : (payload.isComplete ? 1 : 0),
            isSimulated,
            summary,
            payload.startedAt ? sanitizeOpsText(payload.startedAt, 40) : nowIso,
            payload.completedAt ? sanitizeOpsText(payload.completedAt, 40) : nowIso,
            nowIso
        );

        alertMeta = {
            source: checkType === 'restore_drill' ? 'drill' : 'backup',
            severity: 'error',
            fingerprint: `${checkType}:latest`,
            title: checkType === 'restore_drill'
                ? '恢复流程回归演练失败（模拟数据）'
                : (checkType === 'staging_restore' ? 'Staging 真实恢复验证失败' : '真实备份包完整性校验失败'),
            summary: summary || `状态: ${status}`,
            nowIso,
            resolved: status === 'success'
        };
    }

    const deliveryStmt = db.prepare(`
        INSERT INTO ops_event_deliveries (delivery_id, event_type, source, signature_key_id, payload_sha256, received_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6)
    `).bind(deliveryId, eventType, rule.source, keyIdHeader || rule.source, payloadHash, nowIso);

    const alertStmts = alertMeta ? buildOpsAlertStatements(db, alertMeta) : [];

    try {
        await db.batch([deliveryStmt, businessStmt, ...alertStmts]);
    } catch (err) {
        const msg = String(err && err.message || '');
        if (/UNIQUE|constraint/i.test(msg)) {
            const existing = await db.prepare(
                'SELECT payload_sha256, event_type FROM ops_event_deliveries WHERE delivery_id = ?1'
            ).bind(deliveryId).first();
            if (existing) {
                if (existing.payload_sha256 === payloadHash && existing.event_type === eventType) {
                    return jsonResponse({ ok: true, duplicate: true, deliveryId }, 200);
                }
                return jsonResponse({ error: 'delivery_id 已被不同载荷占用' }, 409);
            }
        }
        throw err;
    }

    return jsonResponse({ ok: true, deliveryId, eventType }, 200);
}

/** 公开健康检查：默认快检 D1；?deep=1 额外校验核心表可读与 R2 绑定可达性 */
export async function handleHealthCheck(url, env, db, appVersion) {
    const deep = url && url.searchParams && url.searchParams.get('deep') === '1';
    const runtime = getRuntimeMetadata(env, appVersion);
    let dbOk = true;
    let r2Ok = deep ? true : null;

    try {
        await db.prepare('SELECT 1 AS ok').first();
        if (deep) {
            await db.prepare('SELECT COUNT(*) AS cnt FROM users').first();
        }
    } catch (err) {
        dbOk = false;
        console.error('[health] database probe failed:', err);
    }

    if (deep) {
        if (!env || !env.MEDIA || typeof env.MEDIA.head !== 'function') {
            r2Ok = false;
        } else {
            try {
                await env.MEDIA.head('__health_probe__');
            } catch (err) {
                r2Ok = false;
                console.error('[health] r2 probe failed:', err);
            }
        }
    }

    const ok = dbOk && (r2Ok !== false);
    return jsonResponse(
        {
            ok,
            dbOk,
            ...(deep ? { r2Ok } : {}),
            version: appVersion,
            gitSha: runtime.gitSha,
            time: new Date().toISOString()
        },
        ok ? 200 : 503,
        { 'Cache-Control': 'no-store, no-cache, must-revalidate', 'CDN-Cache-Control': 'no-store' }
    );
}

/** 鉴权后的运维总览与明细接口 */
export async function handleOpsApi(path, method, url, env, db, userId, appVersion) {
    if (!isOpsAuthorized(userId, env)) {
        return jsonResponse({ error: '无权访问系统运维面板' }, 403);
    }

    if (path === '/api/ops/runtime' && method === 'GET') {
        return jsonResponse(getRuntimeMetadata(env, appVersion), 200);
    }

    if (path === '/api/ops/task-runs' && method === 'GET') {
        const taskKey = url.searchParams.get('taskKey');
        const includeHeartbeat = url.searchParams.get('includeHeartbeat') === '1';
        const limit = Math.min(100, Math.max(1, parseInt(url.searchParams.get('limit') || '30', 10) || 30));

        const clauses = [];
        const binds = [];
        if (taskKey) {
            binds.push(taskKey);
            clauses.push(`task_key = ?${binds.length}`);
        }
        if (!includeHeartbeat) {
            clauses.push("run_kind != 'heartbeat'");
        }
        const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        binds.push(limit);
        const rows = await db.prepare(
            `SELECT * FROM ops_task_runs ${where} ORDER BY id DESC LIMIT ?${binds.length}`
        ).bind(...binds).all();
        return jsonResponse({ runs: (rows && rows.results) || [] }, 200);
    }

    if (path === '/api/ops/overview' && method === 'GET') {
        const nowMs = Date.now();
        const heartbeatIntervalMs = getHeartbeatIntervalMs(env);
        const staleThresholdMs = heartbeatIntervalMs * 2 + 120 * 1000;
        const runtime = getRuntimeMetadata(env, appVersion);

        const [tasksRes, runsRes, metricsRunsRes, eventsRes, qaRes, deployRes, checksRes] = await Promise.all([
            db.prepare("SELECT * FROM ops_task_state WHERE task_group != 'lock' ORDER BY task_group ASC, task_key ASC").all(),
            db.prepare("SELECT * FROM ops_task_runs WHERE run_kind != 'heartbeat' ORDER BY id DESC LIMIT 30").all(),
            db.prepare("SELECT task_key, status, duration_ms FROM ops_task_runs WHERE run_kind != 'heartbeat' ORDER BY id DESC LIMIT 200").all(),
            db.prepare('SELECT * FROM ops_events ORDER BY CASE WHEN resolved_at IS NULL THEN 0 ELSE 1 END, last_seen_at DESC LIMIT 30').all(),
            db.prepare(`SELECT * FROM ops_qa_runs ORDER BY ${LATEST_QA_RUN_ORDER_SQL} LIMIT 15`).all(),
            db.prepare('SELECT * FROM ops_deployments ORDER BY completed_at DESC, id DESC LIMIT 15').all(),
            db.prepare('SELECT * FROM ops_backup_checks ORDER BY received_at DESC, id DESC LIMIT 30').all()
        ]);

        const taskMetrics = computeTaskMetricsSummary((metricsRunsRes && metricsRunsRes.results) || []);
        const tasks = ((tasksRes && tasksRes.results) || []).map((t) => {
            const hbMs = t.last_heartbeat_at ? Date.parse(t.last_heartbeat_at) : 0;
            const heartbeatStale = Boolean(hbMs && Number.isFinite(hbMs) && (nowMs - hbMs > staleThresholdMs));
            const m = taskMetrics[t.task_key] || null;
            const nearTimeout = Number(t.last_duration_ms || 0) >= 50000 || Number((m && m.p95DurationMs) || 0) >= 45000;
            return {
                ...t,
                heartbeatStale,
                nearTimeout,
                p95DurationMs: m ? m.p95DurationMs : null,
                avgDurationMs: m ? m.avgDurationMs : null,
                maxDurationMs: m ? m.maxDurationMs : null,
                failureRate: m ? m.failureRate : 0,
                sampleCount: m ? m.sampleCount : 0
            };
        });

        let usage = null;
        try {
            const [gardenRow, filesRow, todayRow] = await Promise.all([
                db.prepare(`SELECT
                    (SELECT COUNT(*) FROM weeklies WHERE is_deleted = 0) AS weeklies,
                    (SELECT COUNT(*) FROM notes WHERE is_deleted = 0) AS notes,
                    (SELECT COUNT(*) FROM quick_feeds WHERE is_deleted = 0) AS feeds,
                    (SELECT COUNT(*) FROM reader_books WHERE is_deleted = 0) AS books`).first(),
                db.prepare('SELECT COUNT(*) AS files, COALESCE(SUM(size), 0) AS filesBytes FROM files WHERE r2_key IS NOT NULL').first(),
                db.prepare("SELECT COUNT(*) AS agentRunsToday FROM agent_runs WHERE date(created_at) = date('now', '+8 hours')").first()
            ]);
            usage = {
                weeklies: Number((gardenRow && gardenRow.weeklies) || 0),
                notes: Number((gardenRow && gardenRow.notes) || 0),
                feeds: Number((gardenRow && gardenRow.feeds) || 0),
                books: Number((gardenRow && gardenRow.books) || 0),
                files: Number((filesRow && filesRow.files) || 0),
                filesBytes: Number((filesRow && filesRow.filesBytes) || 0),
                agentRunsToday: Number((todayRow && todayRow.agentRunsToday) || 0)
            };
        } catch {
            usage = null;
        }

        const qaRuns = (qaRes && qaRes.results) || [];
        const deployments = (deployRes && deployRes.results) || [];
        const checks = (checksRes && checksRes.results) || [];

        const qaLatest = qaRuns[0] || null;
        const qaLatestSuccessful = qaRuns.find((r) => r.status === 'completed' && r.conclusion === 'success') || null;
        const deployLatest = deployments[0] || null;
        const consistency = evaluateVersionConsistency(qaLatest, deployLatest, runtime);

        const latestBackupVerify = checks.find((c) => c.check_type === 'backup_verify') || null;
        const latestRestoreDrill = checks.find((c) => c.check_type === 'restore_drill') || null;
        const latestStagingRestore = checks.find((c) => c.check_type === 'staging_restore') || null;

        return jsonResponse({
            runtime,
            consistency,
            heartbeatIntervalMs,
            usage,
            tasks,
            recentTaskRuns: (runsRes && runsRes.results) || [],
            events: (eventsRes && eventsRes.results) || [],
            qa: {
                latest: qaLatest,
                latestRun: qaLatest,
                latestSuccessfulRun: qaLatestSuccessful,
                history: qaRuns
            },
            deployments: { latest: deployLatest, history: deployments },
            backups: {
                backupVerify: latestBackupVerify,
                restoreDrill: latestRestoreDrill
                    ? { ...latestRestoreDrill, label: '恢复流程回归演练（模拟数据）' }
                    : null,
                stagingRestore: latestStagingRestore || {
                    status: 'not_verified',
                    label: '真实环境恢复验证尚未完成'
                },
                history: checks.map((c) => ({
                    ...c,
                    label: c.check_type === 'restore_drill'
                        ? '恢复流程回归演练（模拟数据）'
                        : (c.check_type === 'backup_verify' ? '真实备份包完整性校验' : 'Staging 真实恢复验证')
                }))
            }
        }, 200);
    }

    return jsonResponse({ error: 'Not found' }, 404);
}
