/**
 * 定时任务编排：网关只保留一行 async scheduled，具体任务在这里分组。
 *
 * 两条 cron（见 wrangler.toml）：
 * - '* * * * *'  高频业务（微信提醒、主动关怀、早 8 点天气关怀、ClawBot 长轮询、Agent 后台续跑）
 * - '13 * * * *' 低频维护（按可配置周期分层执行：6h 审计/一致性/Session/限流，24h 收件箱/日志/Ops/R2 清理）
 */

import { scanAndAudit, cleanupAuditLogs } from './audit.js';
import { cleanExpiredSessions } from './auth.js';
import { cleanupRateLimits } from './security.js';
import { pruneOldBackups } from '../garden/garden-media.js';
import { pollClawAccounts, cleanupClawInbox } from '../bot/bot-claw.js';
import { runOutreachChecks } from '../bot/bot-outreach.js';
import { runReminderChecks } from '../bot/bot-reminders.js';
import { runMorningWeatherCare } from '../bot/bot-weather.js';
import { runAutoResume } from '../agent/agent-scheduler.js';
import { recordTaskOutcome, recordOpsEvent, cleanupOpsHistory, checkDataConsistency } from '../ops/ops-tasks.js';

/** 每分钟触发的那条 cron 表达式，与 wrangler.toml 保持一致 */
export const CLAW_CRON = '* * * * *';

/** 单 Worker 分钟级 Cron 软预算（默认 45s，留出 15s 余量防下一分钟重叠） */
export const MINUTE_CRON_SOFT_BUDGET_MS = 45 * 1000;

function parseNonNegativeMs(raw, fallback) {
    if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

/** 默认低频维护任务周期（小时；0 表示禁用），可通过 env.OPS_MAINTENANCE_SCHEDULE_JSON 覆盖 */
export const MAINTENANCE_DEFAULT_HOURS = Object.freeze({
    hourly_audit_scan: 6,
    hourly_data_consistency: 6,
    hourly_session_cleanup: 6,
    hourly_rate_limit_cleanup: 6,
    hourly_claw_inbox_cleanup: 24,
    hourly_audit_retention: 24,
    hourly_ops_retention: 24,
    hourly_r2_backup_retention: 24
});

export function resolveMaintenanceSchedule(env, overrides = null) {
    const schedule = { ...MAINTENANCE_DEFAULT_HOURS };
    if (env && env.OPS_DISABLE_R2_PRUNE === 'true') {
        schedule.hourly_r2_backup_retention = 0;
    }
    if (env && typeof env.OPS_MAINTENANCE_SCHEDULE_JSON === 'string' && env.OPS_MAINTENANCE_SCHEDULE_JSON.trim()) {
        try {
            const parsed = JSON.parse(env.OPS_MAINTENANCE_SCHEDULE_JSON);
            if (parsed && typeof parsed === 'object') {
                for (const [k, v] of Object.entries(parsed)) {
                    if (k in schedule && Number.isFinite(Number(v)) && Number(v) >= 0) {
                        schedule[k] = Number(v);
                    }
                }
            }
        } catch (err) {
            console.warn('[maintenance] invalid OPS_MAINTENANCE_SCHEDULE_JSON, fallback to default:', err && err.message);
        }
    }
    if (overrides && typeof overrides === 'object') {
        for (const [k, v] of Object.entries(overrides)) {
            if (k in schedule && Number.isFinite(Number(v)) && Number(v) >= 0) {
                schedule[k] = Number(v);
            }
        }
    }
    return schedule;
}

function toEast8SqlDatetime(ms) {
    const d = new Date(ms + 8 * 3600 * 1000);
    return d.toISOString().slice(0, 19).replace('T', ' ');
}

async function isMaintenanceTaskDue(db, taskKey, intervalHours, nowMs, forceAll) {
    if (intervalHours <= 0) return { due: false, disabled: true, lastRunAt: null };
    if (forceAll || !db) return { due: true, disabled: false, lastRunAt: null };
    try {
        const row = await db.prepare('SELECT last_run_at FROM ops_task_state WHERE task_key = ?1').bind(taskKey).first();
        if (!row || !row.last_run_at) return { due: true, disabled: false, lastRunAt: null };
        const lastMs = Date.parse(row.last_run_at);
        if (!Number.isFinite(lastMs)) return { due: true, disabled: false, lastRunAt: null };
        const intervalMs = intervalHours * 3600 * 1000;
        // 留 2 分钟调度抖动容差，避免 13 * * * * 轻微延迟导致多等一整轮
        const due = (nowMs - lastMs) >= (intervalMs - 120 * 1000);
        return { due, disabled: false, lastRunAt: row.last_run_at };
    } catch {
        return { due: true, disabled: false, lastRunAt: null };
    }
}

async function safeRecordTask(db, env, outcome) {
    try {
        await recordTaskOutcome(db, env, outcome);
    } catch (err) {
        console.error('[ops] recordTaskOutcome failed:', err && err.message ? err.message : err);
    }
}

export async function runHourlyMaintenance(env, options = {}) {
    const nowMs = Number.isFinite(options && options.nowMs) ? Number(options.nowMs) : Date.now();
    const forceAll = Boolean(options && options.forceAll);
    const schedule = resolveMaintenanceSchedule(env, options && options.schedule);
    const db = env && env.DB;
    const startMs = Date.now();

    const tasks = [
        ['hourly_audit_scan', 'UGC 增量审计', async ({ lastRunAt }) => {
            const sinceMs = lastRunAt ? Math.max(0, Date.parse(lastRunAt) - 5 * 60 * 1000) : 0;
            const since = sinceMs ? toEast8SqlDatetime(sinceMs) : null;
            const r = await scanAndAudit(db, null, { since });
            console.log('[audit] scheduled scan: scanned=' + r.scanned + ' quarantined=' + r.quarantined + (since ? ' (incremental)' : ' (full)'));
            return { hasWork: r.quarantined > 0, processed: r.scanned, metrics: r };
        }],
        ['hourly_data_consistency', '业务数据一致性巡检', async () => {
            const r = await checkDataConsistency(db, nowMs);
            if (!r.ok) console.warn('[ops] consistency issues:', JSON.stringify(r.issues));
            return { hasWork: !r.ok, processed: r.issues.length, metrics: r };
        }],
        ['hourly_session_cleanup', '过期 Session 清理', async () => {
            const removed = await cleanExpiredSessions(db);
            console.log('[session] scheduled cleanup: removed=' + removed);
            return { hasWork: removed > 0, processed: removed, metrics: { removed } };
        }],
        ['hourly_rate_limit_cleanup', '过期速率限制清理', async () => {
            const removed = await cleanupRateLimits(db);
            console.log('[rate-limit] scheduled cleanup: removed=' + removed);
            return { hasWork: removed > 0, processed: removed, metrics: { removed } };
        }],
        ['hourly_claw_inbox_cleanup', 'ClawBot 收件箱历史清理', async () => {
            const r = await cleanupClawInbox(db);
            console.log('[bot-claw] inbox cleanup: deleted=' + r.deleted);
            return { hasWork: r.deleted > 0, processed: r.deleted, metrics: r };
        }],
        ['hourly_r2_backup_retention', 'R2 旧备份清理', async () => {
            const r = await pruneOldBackups(env);
            console.log('[r2] backup retention: scanned=' + r.scanned + ' deleted=' + r.deleted);
            return { hasWork: r.deleted > 0, processed: r.scanned, metrics: r };
        }],
        ['hourly_audit_retention', '审计与隔离日志清理', async () => {
            const r = await cleanupAuditLogs(db);
            console.log('[audit] retention cleanup: logs=' + r.auditLogs + ' quarantine=' + r.quarantine);
            return { hasWork: (r.auditLogs + r.quarantine) > 0, processed: r.auditLogs + r.quarantine, metrics: r };
        }],
        ['hourly_ops_retention', '运维明细历史清理', async () => {
            const r = await cleanupOpsHistory(db, nowMs);
            console.log('[ops] retention cleanup: runs=' + r.runsDeleted + ' events=' + r.eventsDeleted + ' deliveries=' + r.deliveriesDeleted);
            return { hasWork: (r.runsDeleted + r.eventsDeleted + r.deliveriesDeleted) > 0, processed: r.runsDeleted + r.eventsDeleted + r.deliveriesDeleted, metrics: r };
        }]
    ];

    let executed = 0;
    let skipped = 0;
    let succeeded = 0;
    let failed = 0;
    const failedTasks = [];

    for (const [taskKey, displayName, taskFn] of tasks) {
        const intervalHours = schedule[taskKey] ?? 24;
        const dueState = await isMaintenanceTaskDue(db, taskKey, intervalHours, nowMs, forceAll);
        if (!dueState.due) {
            skipped += 1;
            continue;
        }
        executed += 1;
        const t0 = Date.now();
        try {
            const res = await taskFn(dueState) || {};
            succeeded += 1;
            await safeRecordTask(db, env, {
                taskKey,
                taskGroup: 'hourly_cron',
                displayName,
                ok: true,
                hasWork: Boolean(res.hasWork),
                processedCount: Number(res.processed || 0),
                durationMs: Date.now() - t0,
                nowMs,
                forceStateUpdate: true,
                summary: `周期 ${intervalHours}h · 处理=${Number(res.processed || 0)}`,
                metrics: res.metrics
            });
        } catch (err) {
            failed += 1;
            const msg = err && err.message ? err.message : String(err);
            failedTasks.push(`${displayName}: ${msg}`);
            console.error('[scheduled] ' + taskKey + ' failed:', err);
            await safeRecordTask(db, env, {
                taskKey,
                taskGroup: 'hourly_cron',
                displayName,
                ok: false,
                hasWork: true,
                failedCount: 1,
                durationMs: Date.now() - t0,
                nowMs,
                forceStateUpdate: true,
                error: err
            });
        }
    }

    const partialFailure = failed > 0 && succeeded > 0;
    const allFailed = failed > 0 && succeeded === 0 && executed > 0;
    const anyWork = failed > 0;
    await safeRecordTask(db, env, {
        taskKey: 'hourly_maintenance',
        taskGroup: 'hourly_cron',
        displayName: '低频维护总调度',
        runKind: 'maintenance',
        ok: !allFailed,
        partialFailure,
        skipped: executed === 0 && failed === 0,
        hasWork: anyWork,
        processedCount: executed,
        failedCount: failed,
        durationMs: Date.now() - startMs,
        nowMs,
        summary: executed === 0
            ? `本小时无到期维护任务（跳过 ${skipped} 项）`
            : (failed > 0
                ? `维护部分失败 (${succeeded}/${executed} 成功, 跳过 ${skipped}): ${failedTasks.join('; ')}`
                : `维护完成 (执行 ${succeeded} 项, 跳过 ${skipped} 项)`),
        error: failed > 0 ? failedTasks[0] : null,
        details: { executed, skipped, succeeded, failed, failedTasks }
    });

    return { executed, skipped, succeeded, failed };
}

/** pollOptions 透传给 pollClawAccounts；ctx 用于把重活交给 waitUntil */
export async function runScheduled(env, event, pollOptions, ctx) {
    if (event && event.cron === CLAW_CRON) {
        const minuteStartMs = Date.now();
        const rawMinuteBudget = pollOptions && pollOptions.minuteBudgetMs !== undefined
            ? pollOptions.minuteBudgetMs
            : (env && env.MINUTE_CRON_BUDGET_MS);
        const parsedMinuteBudget = parseNonNegativeMs(rawMinuteBudget, MINUTE_CRON_SOFT_BUDGET_MS);
        const minuteBudgetMs = parsedMinuteBudget > 0 ? parsedMinuteBudget : MINUTE_CRON_SOFT_BUDGET_MS;
        const scheduledMs = Number.isFinite(pollOptions && pollOptions.nowMs)
            ? Number(pollOptions.nowMs)
            : (event && event.scheduledTime ? Number(event.scheduledTime) : Date.now());
        const db = env && env.DB;

        // 1. 用户定点提醒
        {
            const t0 = Date.now();
            try {
                const r = await runReminderChecks(env, db, undefined, pollOptions) || {};
                const due = Number(r.due || 0);
                const sent = Number(r.sent || 0);
                const missed = Number(r.missed || 0);
                const failed = Number(r.failed || 0);
                const asked = Number(r.asked || 0);
                await safeRecordTask(db, env, {
                    taskKey: 'bot_reminders',
                    taskGroup: 'minute_cron',
                    displayName: '微信提醒扫描与发送',
                    ok: failed === 0,
                    partialFailure: failed > 0 && sent > 0,
                    hasWork: due > 0 || sent > 0 || asked > 0 || missed > 0 || failed > 0,
                    processedCount: due,
                    deliveredCount: sent,
                    failedCount: failed,
                    durationMs: Date.now() - t0,
                    nowMs: scheduledMs,
                    summary: (due || sent || failed || missed)
                        ? `到期=${due}, 实际送达=${sent}, 追问=${asked}, 过期=${missed}, 失败=${failed}`
                        : '无到期提醒',
                    error: failed > 0 ? `提醒发送失败 ${failed} 条` : null,
                    metrics: { due, sent, asked, missed, failed }
                });
            } catch (err) {
                console.error('[scheduled] bot reminders failed:', err);
                await safeRecordTask(db, env, {
                    taskKey: 'bot_reminders',
                    taskGroup: 'minute_cron',
                    displayName: '微信提醒扫描与发送',
                    ok: false,
                    hasWork: true,
                    failedCount: 1,
                    durationMs: Date.now() - t0,
                    nowMs: scheduledMs,
                    error: err
                });
            }
        }

        // 2. 主动关怀
        {
            const t0 = Date.now();
            try {
                const r = await runOutreachChecks(env, db, undefined, pollOptions) || {};
                const sent = Number(r.sent || 0);
                const skipped = Number(r.skipped || 0);
                const failed = Number(r.failed || 0);
                const isErr = r.state === 'error' || failed > 0;
                const isSkipped = !isErr && (r.state === 'closed' || r.state === 'no-llm' || r.state === 'no-db');
                await safeRecordTask(db, env, {
                    taskKey: 'bot_outreach',
                    taskGroup: 'minute_cron',
                    displayName: '主动关怀检查',
                    ok: !isErr,
                    partialFailure: isErr && sent > 0,
                    skipped: isSkipped,
                    hasWork: sent > 0 || failed > 0,
                    processedCount: sent + skipped + failed,
                    deliveredCount: sent,
                    failedCount: failed,
                    durationMs: Date.now() - t0,
                    nowMs: scheduledMs,
                    summary: (sent || failed) ? `发送=${sent}, 跳过=${skipped}, 失败=${failed}` : `状态=${r.state || 'idle'}`,
                    error: isErr ? `主动关怀异常 state=${r.state} failed=${failed}` : null,
                    metrics: r
                });
            } catch (err) {
                console.error('[scheduled] bot outreach failed:', err);
                await safeRecordTask(db, env, {
                    taskKey: 'bot_outreach',
                    taskGroup: 'minute_cron',
                    displayName: '主动关怀检查',
                    ok: false,
                    hasWork: true,
                    failedCount: 1,
                    durationMs: Date.now() - t0,
                    nowMs: scheduledMs,
                    error: err
                });
            }
        }

        // 3. 每天早上 8:00（东八区）执行智能天气关怀
        const east8Date = new Date(scheduledMs + 8 * 3600 * 1000);
        if (east8Date.getUTCHours() === 8 && east8Date.getUTCMinutes() < 15) {
            const t0 = Date.now();
            try {
                const r = await runMorningWeatherCare(env, db, undefined, { ...(pollOptions || {}), nowMs: scheduledMs }) || {};
                const checked = Number(r.checked || 0);
                const notified = Number(r.notified || 0);
                const failed = Number(r.failed || 0);
                await safeRecordTask(db, env, {
                    taskKey: 'bot_weather_care',
                    taskGroup: 'minute_cron',
                    displayName: '早间天气关怀',
                    ok: failed === 0,
                    partialFailure: failed > 0 && notified > 0,
                    hasWork: notified > 0 || failed > 0,
                    processedCount: checked,
                    deliveredCount: notified,
                    failedCount: failed,
                    durationMs: Date.now() - t0,
                    nowMs: scheduledMs,
                    summary: `检查=${checked}, 实际推送=${notified}, 静默=${r.silent || 0}, 失败=${failed}`,
                    error: failed > 0 ? `天气关怀失败 ${failed} 个账号` : null,
                    metrics: r
                });
            } catch (err) {
                console.error('[scheduled] bot weather care failed:', err);
                await safeRecordTask(db, env, {
                    taskKey: 'bot_weather_care',
                    taskGroup: 'minute_cron',
                    displayName: '早间天气关怀',
                    ok: false,
                    hasWork: true,
                    failedCount: 1,
                    durationMs: Date.now() - t0,
                    nowMs: scheduledMs,
                    error: err
                });
            }
        }

        const opts = Object.assign({}, pollOptions);
        const elapsedBeforePoll = Date.now() - minuteStartMs;
        const remainingBudgetMs = Math.max(0, minuteBudgetMs - elapsedBeforePoll);
        if (opts.budgetMs === undefined) {
            const envPollBudget = parseNonNegativeMs(env && env.CLAW_POLL_BUDGET_MS, null);
            if (envPollBudget !== null) {
                opts.budgetMs = Math.min(envPollBudget, Math.max(5000, remainingBudgetMs - 3000));
            } else if (remainingBudgetMs < 28000) {
                opts.budgetMs = Math.max(5000, remainingBudgetMs - 3000);
            }
        }
        if (!opts.defer && ctx && typeof ctx.waitUntil === 'function') opts.defer = (task) => ctx.waitUntil(task);

        // 4 & 5. 并发执行：ClawBot 长轮询与 Agent 后台续跑
        await Promise.allSettled([
            (async () => {
                const t0 = Date.now();
                try {
                    const r = await pollClawAccounts(env, db, undefined, opts) || {};
                    const errors = Number(r.errors || 0);
                    const lockErrors = Number(r.lockErrors || 0);
                    await safeRecordTask(db, env, {
                        taskKey: 'bot_claw_poll',
                        taskGroup: 'minute_cron',
                        displayName: 'ClawBot 长轮询',
                        ok: errors === 0,
                        skipped: Number(r.accounts || 0) === 0,
                        hasWork: errors > 0,
                        processedCount: Number(r.accounts || 0),
                        failedCount: errors,
                        durationMs: Date.now() - t0,
                        nowMs: scheduledMs,
                        summary: errors > 0
                            ? `轮询异常 accounts=${r.accounts} errors=${errors} lockErrors=${lockErrors}`
                            : `accounts=${r.accounts || 0} polls=${r.polls || 0} overlapSkipped=${r.skippedOverlap || 0}`,
                        error: errors > 0 ? (r.lastError || `轮询失败 ${errors} 个账号`) : null,
                        metrics: { accounts: r.accounts || 0, errors, lockErrors, polls: r.polls || 0, skippedOverlap: r.skippedOverlap || 0 }
                    });
                } catch (err) {
                    console.error('[scheduled] bot poll failed:', err);
                    await safeRecordTask(db, env, {
                        taskKey: 'bot_claw_poll',
                        taskGroup: 'minute_cron',
                        displayName: 'ClawBot 长轮询',
                        ok: false,
                        hasWork: true,
                        failedCount: 1,
                        durationMs: Date.now() - t0,
                        nowMs: scheduledMs,
                        error: err
                    });
                }
            })(),
            (async () => {
                const t0 = Date.now();
                try {
                    const r = await runAutoResume(env, pollOptions) || {};
                    const processed = Number(r.processed || 0);
                    const failed = Number(r.failed || 0);
                    if (processed) console.log('[scheduled] agent auto resume: processed=' + processed + ' failed=' + failed);
                    await safeRecordTask(db, env, {
                        taskKey: 'agent_auto_resume',
                        taskGroup: 'minute_cron',
                        displayName: 'Agent 后台调度',
                        ok: failed === 0,
                        partialFailure: failed > 0 && processed > failed,
                        skipped: Boolean(r.skipped),
                        skipReason: r.reason || null,
                        hasWork: processed > 0 || failed > 0,
                        processedCount: processed,
                        failedCount: failed,
                        durationMs: Date.now() - t0,
                        nowMs: scheduledMs,
                        summary: r.skipped
                            ? (r.reason === 'disabled' ? '已禁用，跳过' : '未配置 LLM_API_KEY，跳过')
                            : (processed > 0 ? `处理=${processed}, 失败=${failed}` : '无待续跑任务'),
                        error: failed > 0 ? `Agent 续跑失败 ${failed} 次` : null,
                        metrics: { processed, failed, skipped: Boolean(r.skipped), reason: r.reason || null }
                    });
                } catch (err) {
                    console.error('[scheduled] agent auto resume failed:', err);
                    await safeRecordTask(db, env, {
                        taskKey: 'agent_auto_resume',
                        taskGroup: 'minute_cron',
                        displayName: 'Agent 后台调度',
                        ok: false,
                        hasWork: true,
                        failedCount: 1,
                        durationMs: Date.now() - t0,
                        nowMs: scheduledMs,
                        error: err
                    });
                }
            })()
        ]);
        const totalMinuteMs = Date.now() - minuteStartMs;
        if (minuteBudgetMs > 0 && totalMinuteMs > minuteBudgetMs) {
            console.warn(`[scheduled] minute cron exceeded soft budget: ${totalMinuteMs}ms > ${minuteBudgetMs}ms`);
            if (db) {
                await recordOpsEvent(db, {
                    source: 'cron',
                    severity: 'warn',
                    fingerprint: 'cron:minute:budget_exceeded',
                    title: '分钟级 Cron 超过软预算耗时',
                    summary: `单次总耗时 ${totalMinuteMs}ms（软预算 ${minuteBudgetMs}ms）`,
                    details: { totalMinuteMs, minuteBudgetMs },
                    nowMs: scheduledMs
                });
            }
        }
        return;
    }
    await runHourlyMaintenance(env, pollOptions);
}
