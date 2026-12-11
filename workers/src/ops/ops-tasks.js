/**
 * 定时任务运维状态追踪、15 分钟心跳节流、故障指纹去重与历史清理。
 *
 * 设计约束：
 * - 空轮询不写 ops_task_runs，也不每分钟写 D1；仅在首次初始化、达到心跳间隔（默认 15 分钟）、
 *   有实际业务处理、发生异常或状态恢复时才写入。
 * - 相同原因的连续故障通过 fingerprint 在 ops_events 中聚合计数，同时保留最新失败时间。
 * - 低频维护任务支持 partial_failure（部分子任务失败时不得标为完全成功）。
 */

export const DEFAULT_HEARTBEAT_INTERVAL_MS = 15 * 60 * 1000;
export const OPS_RUNS_RETENTION_DAYS = 30;
export const OPS_EVENTS_RETENTION_DAYS = 30;
export const OPS_DELIVERIES_RETENTION_DAYS = 14;

/** 从环境变量读取心跳间隔（默认 15 分钟，最低 60 秒） */
export function getHeartbeatIntervalMs(env) {
    const rawMin = env && env.OPS_HEARTBEAT_INTERVAL_MINUTES;
    if (rawMin !== undefined && rawMin !== null && rawMin !== '') {
        const parsed = Number(rawMin);
        if (Number.isFinite(parsed) && parsed > 0) {
            return Math.max(60 * 1000, Math.round(parsed * 60 * 1000));
        }
    }
    const rawSec = env && env.OPS_HEARTBEAT_INTERVAL_SEC;
    if (rawSec !== undefined && rawSec !== null && rawSec !== '') {
        const parsed = Number(rawSec);
        if (Number.isFinite(parsed) && parsed > 0) {
            return Math.max(60 * 1000, Math.round(parsed * 1000));
        }
    }
    return DEFAULT_HEARTBEAT_INTERVAL_MS;
}

/** 脱敏并截断文本，避免把密钥/Token/超长堆栈写入运维库 */
export function sanitizeOpsText(input, maxLen = 400) {
    if (input === undefined || input === null) return '';
    let s = String(input)
        .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
        .replace(/gh[pousr]_[A-Za-z0-9_]{10,}/g, '[REDACTED_GH_TOKEN]')
        .replace(/pbkdf2\$[^\s'"]+/gi, '[REDACTED_HASH]')
        .replace(/\s+/g, ' ')
        .trim();
    if (s.length > maxLen) s = s.slice(0, maxLen - 1) + '…';
    return s;
}

/** 生成稳定的故障指纹，用于连续相同故障去重 */
export function buildErrorFingerprint(taskKey, err) {
    const msg = sanitizeOpsText(
        err && typeof err === 'object' ? (err.message || String(err)) : String(err || 'unknown_error'),
        120
    )
        .replace(/\b\d{4,}\b/g, '#')
        .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, '<uuid>');
    return `${taskKey}:${msg || 'unknown_error'}`;
}

/**
 * 记录一次定时任务的执行结果（带心跳节流与故障去重）。
 */
export async function recordTaskOutcome(db, env, outcome) {
    if (!db || !outcome || !outcome.taskKey) return { writtenState: false, writtenRun: false };
    const nowMs = Number.isFinite(outcome.nowMs) ? Number(outcome.nowMs) : Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const heartbeatIntervalMs = getHeartbeatIntervalMs(env);

    const taskKey = String(outcome.taskKey);
    const taskGroup = String(outcome.taskGroup || 'minute_cron');
    const displayName = String(outcome.displayName || taskKey);
    const ok = outcome.ok !== false;
    const partialFailure = Boolean(outcome.partialFailure);
    const hasFailure = !ok || partialFailure;
    const skipped = Boolean(outcome.skipped) && !hasFailure;
    const hasWork = Boolean(outcome.hasWork);
    const processedCount = Math.max(0, Number(outcome.processedCount || 0));
    const failedCount = Math.max(0, Number(outcome.failedCount || 0));
    const deliveredCount = Math.max(0, Number(outcome.deliveredCount || 0));
    const durationMs = Math.max(0, Math.round(Number(outcome.durationMs || 0)));
    const summary = sanitizeOpsText(outcome.summary || '', 300);
    const detailsJson = outcome.details ? sanitizeOpsText(JSON.stringify(outcome.details), 1500) : null;
    const metricsJson = outcome.metrics ? sanitizeOpsText(JSON.stringify(outcome.metrics), 800) : null;

    let prev = null;
    try {
        prev = await db.prepare('SELECT * FROM ops_task_state WHERE task_key = ?1').bind(taskKey).first();
    } catch (err) {
        // 测试环境或迁移尚未应用时静默降级，不阻断主业务
        return { writtenState: false, writtenRun: false, skippedMissingTable: true };
    }

    const prevHeartbeatMs = prev && prev.last_heartbeat_at ? Date.parse(prev.last_heartbeat_at) : 0;
    const heartbeatDue = !prev || !Number.isFinite(prevHeartbeatMs) || (nowMs - prevHeartbeatMs >= heartbeatIntervalMs);
    const prevConsecutive = prev ? Number(prev.consecutive_failures || 0) : 0;
    const recovered = !hasFailure && prevConsecutive > 0;

    // 关键：正常空轮询且未到 15 分钟心跳点时，不写 D1
    if (!outcome.forceStateUpdate && !hasFailure && !hasWork && !recovered && !heartbeatDue) {
        return { writtenState: false, writtenRun: false };
    }

    const nextStatus = !ok
        ? 'failed'
        : (partialFailure ? 'degraded' : (skipped ? (outcome.skipReason === 'disabled' ? 'disabled' : 'skipped') : 'ok'));
    const nextConsecutive = hasFailure ? prevConsecutive + 1 : 0;
    const nextHeartbeatAt = heartbeatDue || hasFailure || hasWork || recovered ? nowIso : (prev ? prev.last_heartbeat_at : nowIso);
    const nextSuccessAt = !hasFailure ? nowIso : (prev ? prev.last_success_at : null);
    const nextFailureAt = hasFailure ? nowIso : (prev ? prev.last_failure_at : null);
    const errorFp = hasFailure ? buildErrorFingerprint(taskKey, outcome.error || summary || 'task_failed') : null;
    const errorSummary = hasFailure ? sanitizeOpsText(outcome.error ? (outcome.error.message || outcome.error) : summary, 300) : null;

    await db.prepare(`
        INSERT INTO ops_task_state (
            task_key, task_group, display_name, status,
            last_run_at, last_heartbeat_at, last_success_at, last_failure_at,
            last_duration_ms, consecutive_failures, last_error_fingerprint, last_error_summary,
            last_metrics_json, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?5)
        ON CONFLICT(task_key) DO UPDATE SET
            task_group = excluded.task_group,
            display_name = excluded.display_name,
            status = excluded.status,
            last_run_at = excluded.last_run_at,
            last_heartbeat_at = excluded.last_heartbeat_at,
            last_success_at = excluded.last_success_at,
            last_failure_at = excluded.last_failure_at,
            last_duration_ms = excluded.last_duration_ms,
            consecutive_failures = excluded.consecutive_failures,
            last_error_fingerprint = excluded.last_error_fingerprint,
            last_error_summary = excluded.last_error_summary,
            last_metrics_json = excluded.last_metrics_json,
            updated_at = excluded.updated_at
    `).bind(
        taskKey, taskGroup, displayName, nextStatus,
        nowIso, nextHeartbeatAt, nextSuccessAt, nextFailureAt,
        durationMs, nextConsecutive, errorFp, errorSummary,
        metricsJson
    ).run();

    let writtenRun = false;
    if (hasFailure || hasWork || recovered) {
        const runKind = hasFailure ? 'failure' : (recovered ? 'recovery' : (outcome.runKind || 'work'));
        const runStatus = !ok ? 'failed' : (partialFailure ? 'partial_failure' : 'success');
        await db.prepare(`
            INSERT INTO ops_task_runs (
                task_key, run_kind, status, processed_count, failed_count, delivered_count,
                duration_ms, summary, error_fingerprint, details_json, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
        `).bind(
            taskKey, runKind, runStatus, processedCount, failedCount, deliveredCount,
            durationMs, summary || (recovered ? '任务已恢复正常' : ''), errorFp, detailsJson, nowIso
        ).run();
        writtenRun = true;
    }

    if (hasFailure && errorFp) {
        const existingEvent = await db.prepare(
            "SELECT id, occurrence_count FROM ops_events WHERE source = 'cron' AND task_key = ?1 AND fingerprint = ?2 AND resolved_at IS NULL ORDER BY id DESC LIMIT 1"
        ).bind(taskKey, errorFp).first();
        if (existingEvent) {
            await db.prepare(
                'UPDATE ops_events SET occurrence_count = ?1, last_seen_at = ?2, summary = ?3, details_json = ?4 WHERE id = ?5'
            ).bind(
                Number(existingEvent.occurrence_count || 1) + 1,
                nowIso,
                errorSummary || summary,
                detailsJson,
                existingEvent.id
            ).run();
        } else {
            await db.prepare(`
                INSERT INTO ops_events (
                    source, task_key, severity, fingerprint, title, summary,
                    occurrence_count, first_seen_at, last_seen_at, details_json
                ) VALUES ('cron', ?1, ?2, ?3, ?4, ?5, 1, ?6, ?6, ?7)
            `).bind(
                taskKey,
                ok ? 'warn' : 'error',
                errorFp,
                `${displayName} 执行异常`,
                errorSummary || summary,
                nowIso,
                detailsJson
            ).run();
        }
    } else if (recovered) {
        await db.prepare(
            "UPDATE ops_events SET resolved_at = ?1 WHERE source = 'cron' AND task_key = ?2 AND resolved_at IS NULL"
        ).bind(nowIso, taskKey).run();
    }

    return { writtenState: true, writtenRun };
}

/** 清理过期的运维历史明细与事件去重记录（由每小时维护任务调用） */
export async function cleanupOpsHistory(db, nowMs = Date.now()) {
    if (!db) return { runsDeleted: 0, eventsDeleted: 0, deliveriesDeleted: 0 };
    const runsCutoff = new Date(nowMs - OPS_RUNS_RETENTION_DAYS * 86400 * 1000).toISOString();
    const eventsCutoff = new Date(nowMs - OPS_EVENTS_RETENTION_DAYS * 86400 * 1000).toISOString();
    const deliveriesCutoff = new Date(nowMs - OPS_DELIVERIES_RETENTION_DAYS * 86400 * 1000).toISOString();

    try {
        const r1 = await db.prepare('DELETE FROM ops_task_runs WHERE created_at < ?1').bind(runsCutoff).run();
        const r2 = await db.prepare('DELETE FROM ops_events WHERE resolved_at IS NOT NULL AND resolved_at < ?1').bind(eventsCutoff).run();
        const r3 = await db.prepare('DELETE FROM ops_event_deliveries WHERE received_at < ?1').bind(deliveriesCutoff).run();
        return {
            runsDeleted: Number((r1 && r1.meta && r1.meta.changes) || 0),
            eventsDeleted: Number((r2 && r2.meta && r2.meta.changes) || 0),
            deliveriesDeleted: Number((r3 && r3.meta && r3.meta.changes) || 0)
        };
    } catch {
        return { runsDeleted: 0, eventsDeleted: 0, deliveriesDeleted: 0 };
    }
}

/**
 * 通用运维异常/告警事件写入（按 source + fingerprint 去重聚合，保留最新发生时间）。
 * 供 API 5xx、外部上游失败、数据一致性巡检复用，绝不抛出阻断主流程。
 */
export async function recordOpsEvent(db, {
    source,
    taskKey = null,
    severity = 'error',
    fingerprint,
    title,
    summary = '',
    details = null,
    nowMs = Date.now()
}) {
    if (!db || !source || !fingerprint || !title) return false;
    const nowIso = new Date(nowMs).toISOString();
    const safeTitle = sanitizeOpsText(title, 160);
    const safeSummary = sanitizeOpsText(summary, 400);
    const detailsJson = details ? sanitizeOpsText(JSON.stringify(details), 1200) : null;
    try {
        const existing = await db.prepare(
            'SELECT id, occurrence_count FROM ops_events WHERE source = ?1 AND fingerprint = ?2 AND resolved_at IS NULL ORDER BY id DESC LIMIT 1'
        ).bind(source, fingerprint).first();
        if (existing) {
            await db.prepare(
                'UPDATE ops_events SET occurrence_count = ?1, last_seen_at = ?2, summary = ?3, details_json = COALESCE(?4, details_json) WHERE id = ?5'
            ).bind(Number(existing.occurrence_count || 1) + 1, nowIso, safeSummary, detailsJson, existing.id).run();
        } else {
            await db.prepare(`
                INSERT INTO ops_events (
                    source, task_key, severity, fingerprint, title, summary,
                    occurrence_count, first_seen_at, last_seen_at, details_json
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7, ?8)
            `).bind(source, taskKey, severity, fingerprint, safeTitle, safeSummary, nowIso, detailsJson).run();
        }
        return true;
    } catch {
        return false;
    }
}

/**
 * 业务数据一致性轻量只读巡检（毫秒级，无异常时不写 D1）。
 * 覆盖：files 元数据完整性、reader_progress 异常范围、核心资产孤儿 user_id。
 */
export async function checkDataConsistency(db, nowMs = Date.now()) {
    if (!db) return { ok: true, issues: [] };
    const issues = [];
    const checks = [
        ['files_missing_size', "SELECT COUNT(*) AS cnt FROM files WHERE r2_key IS NOT NULL AND r2_key != '' AND (size IS NULL OR size <= 0)"],
        ['reader_progress_invalid', 'SELECT COUNT(*) AS cnt FROM reader_progress WHERE chapter_index < 0 OR scroll_percentage < 0 OR scroll_percentage > 100'],
        ['weeklies_orphan', 'SELECT COUNT(*) AS cnt FROM weeklies WHERE is_deleted = 0 AND user_id IS NULL'],
        ['notes_orphan', 'SELECT COUNT(*) AS cnt FROM notes WHERE is_deleted = 0 AND user_id IS NULL'],
        ['feeds_orphan', 'SELECT COUNT(*) AS cnt FROM quick_feeds WHERE is_deleted = 0 AND user_id IS NULL']
    ];
    for (const [key, sql] of checks) {
        try {
            const row = await db.prepare(sql).first();
            const cnt = Number((row && row.cnt) || 0);
            if (cnt > 0) issues.push({ key, count: cnt });
        } catch {
            /* audit-ignore: intentional-fallback 兼容裁剪测试库缺表场景 */
        }
    }

    const nowIso = new Date(nowMs).toISOString();
    if (issues.length > 0) {
        await recordOpsEvent(db, {
            source: 'consistency',
            severity: 'warn',
            fingerprint: 'consistency:daily-scan',
            title: '发现业务数据一致性异常',
            summary: issues.map((i) => `${i.key}=${i.count}`).join(', '),
            details: { issues },
            nowMs
        });
    } else {
        try {
            await db.prepare(
                "UPDATE ops_events SET resolved_at = ?1 WHERE source = 'consistency' AND fingerprint = 'consistency:daily-scan' AND resolved_at IS NULL"
            ).bind(nowIso).run();
        } catch (err) {
            console.warn('[ops] resolve consistency event failed:', err && err.message);
        }
    }
    return { ok: issues.length === 0, issues };
}

/**
 * 基于近期非心跳运行记录聚合各任务的性能与稳定性指标（P95/均值/最大耗时、失败率）。
 * 用于单 Worker 分钟级 Cron 预算治理与未来拆分决策的量化依据。
 */
export function computeTaskMetricsSummary(runs) {
    const groups = new Map();
    for (const row of Array.isArray(runs) ? runs : []) {
        const key = row && row.task_key ? String(row.task_key) : '';
        if (!key) continue;
        let bucket = groups.get(key);
        if (!bucket) {
            bucket = { durations: [], failures: 0, total: 0 };
            groups.set(key, bucket);
        }
        bucket.total += 1;
        const st = String(row.status || '').toLowerCase();
        if (st === 'failure' || st === 'error' || st === 'partial_failure') {
            bucket.failures += 1;
        }
        const dur = Number(row.duration_ms);
        if (Number.isFinite(dur) && dur >= 0) bucket.durations.push(dur);
    }

    const summary = {};
    for (const [key, bucket] of groups.entries()) {
        const sorted = bucket.durations.slice().sort((a, b) => a - b);
        const n = sorted.length;
        const p95Idx = n > 0 ? Math.min(n - 1, Math.max(0, Math.ceil(n * 0.95) - 1)) : -1;
        const sum = sorted.reduce((acc, v) => acc + v, 0);
        summary[key] = {
            sampleCount: bucket.total,
            failureCount: bucket.failures,
            failureRate: bucket.total > 0 ? Math.round((bucket.failures / bucket.total) * 1000) / 1000 : 0,
            p95DurationMs: p95Idx >= 0 ? Math.round(sorted[p95Idx]) : null,
            avgDurationMs: n > 0 ? Math.round(sum / n) : null,
            maxDurationMs: n > 0 ? Math.round(sorted[n - 1]) : null
        };
    }
    return summary;
}
