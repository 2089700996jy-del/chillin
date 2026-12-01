/**
 * 定时任务编排：网关只保留一行 async scheduled，具体任务在这里分组。
 *
 * 两条 cron（见 wrangler.toml）：
 * - '* * * * *'  微信 ClawBot 与 Agent 调度：先处理用户自己设的定点提醒（到点必达，单轮最多 5 条），
 *               再看要不要主动关怀（每天至多一次，绝大多数分钟只做几次廉价判断），
 *               然后长轮询（55s 预算内持续拉取）与 Agent 后台续跑并行并发执行
 *               （避免长轮询串行耗尽 55s 导致 Agent 调度饥饿与超时被强杀）。
 * - '13 * * * *' 每小时维护：UGC 扫描、Session 清理、限流窗口清理、R2 备份保留、审计日志保留、运维历史清理
 *
 * 两次触发共用一个 scheduled 入口，靠 event.cron 分流——否则每分钟一次的触发
 * 会把按小时设计的维护任务带着跑 60 遍。
 */

import { scanAndAudit, cleanupAuditLogs } from './audit.js';
import { cleanExpiredSessions } from './auth.js';
import { cleanupRateLimits } from './security-network.js';
import { pruneOldBackups } from './garden-media.js';
import { pollClawAccounts, cleanupClawInbox } from './bot-claw.js';
import { runOutreachChecks } from './bot-outreach.js';
import { runReminderChecks } from './bot-reminders.js';
import { runMorningWeatherCare } from './bot-weather.js';
import { runAutoResume } from './agent-scheduler.js';
import { recordTaskOutcome, cleanupOpsHistory, checkDataConsistency } from './ops-tasks.js';

/** 每分钟触发的那条 cron 表达式，与 wrangler.toml 保持一致 */
export const CLAW_CRON = '* * * * *';

async function safeRecordTask(db, env, outcome) {
    try {
        await recordTaskOutcome(db, env, outcome);
    } catch (err) {
        console.error('[ops] recordTaskOutcome failed:', err && err.message ? err.message : err);
    }
}

export async function runHourlyMaintenance(env, options = {}) {
    const nowMs = Number.isFinite(options && options.nowMs) ? Number(options.nowMs) : Date.now();
    const startMs = Date.now();
    const tasks = [
        ['audit scan', async () => {
            const r = await scanAndAudit(env.DB);
            console.log('[audit] scheduled scan: scanned=' + r.scanned + ' quarantined=' + r.quarantined);
            return r;
        }],
        ['session cleanup', async () => {
            const removed = await cleanExpiredSessions(env.DB);
            console.log('[session] scheduled cleanup: removed=' + removed);
            return { removed };
        }],
        ['rate-limit cleanup', async () => {
            const removed = await cleanupRateLimits(env.DB);
            console.log('[rate-limit] scheduled cleanup: removed=' + removed);
            return { removed };
        }],
        ['bot-claw inbox retention', async () => {
            const r = await cleanupClawInbox(env.DB);
            console.log('[bot-claw] inbox cleanup: deleted=' + r.deleted);
            return r;
        }],
        ['r2 backup retention', async () => {
            const r = await pruneOldBackups(env);
            console.log('[r2] backup retention: scanned=' + r.scanned + ' deleted=' + r.deleted);
            return r;
        }],
        ['audit retention', async () => {
            const r = await cleanupAuditLogs(env.DB);
            console.log('[audit] retention cleanup: logs=' + r.auditLogs + ' quarantine=' + r.quarantine);
            return r;
        }],
        ['ops history retention', async () => {
            const r = await cleanupOpsHistory(env.DB, nowMs);
            console.log('[ops] retention cleanup: runs=' + r.runsDeleted + ' events=' + r.eventsDeleted + ' deliveries=' + r.deliveriesDeleted);
            return r;
        }],
        ['data consistency check', async () => {
            const r = await checkDataConsistency(env.DB, nowMs);
            if (!r.ok) console.warn('[ops] consistency issues:', JSON.stringify(r.issues));
            return r;
        }]
    ];

    let succeeded = 0;
    let failed = 0;
    const failedTasks = [];
    for (const [label, task] of tasks) {
        try {
            await task();
            succeeded += 1;
        } catch (err) {
            failed += 1;
            const msg = err && err.message ? err.message : String(err);
            failedTasks.push(`${label}: ${msg}`);
            console.error('[scheduled] ' + label + ' failed:', err);
        }
    }

    const partialFailure = failed > 0 && succeeded > 0;
    const allFailed = failed > 0 && succeeded === 0;
    await safeRecordTask(env && env.DB, env, {
        taskKey: 'hourly_maintenance',
        taskGroup: 'hourly_cron',
        displayName: '每小时系统维护',
        runKind: 'maintenance',
        ok: !allFailed,
        partialFailure,
        hasWork: true,
        processedCount: tasks.length,
        failedCount: failed,
        durationMs: Date.now() - startMs,
        nowMs,
        summary: failed > 0
            ? `维护部分失败 (${succeeded}/${tasks.length} 成功): ${failedTasks.join('; ')}`
            : `维护完成 (${succeeded}/${tasks.length} 子任务全部成功)`,
        error: failed > 0 ? failedTasks[0] : null,
        details: { succeeded, failed, failedTasks }
    });
}

/** pollOptions 透传给 pollClawAccounts；ctx 用于把重活交给 waitUntil */
export async function runScheduled(env, event, pollOptions, ctx) {
    if (event && event.cron === CLAW_CRON) {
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
                await safeRecordTask(db, env, {
                    taskKey: 'bot_outreach',
                    taskGroup: 'minute_cron',
                    displayName: '主动关怀检查',
                    ok: !isErr,
                    partialFailure: isErr && sent > 0,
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
        if (opts.budgetMs === undefined && env && env.CLAW_POLL_BUDGET_MS != null && env.CLAW_POLL_BUDGET_MS !== '') {
            opts.budgetMs = Number(env.CLAW_POLL_BUDGET_MS);
        }
        if (!opts.defer && ctx && typeof ctx.waitUntil === 'function') opts.defer = (task) => ctx.waitUntil(task);

        // 4 & 5. 并发执行：ClawBot 长轮询与 Agent 后台续跑
        await Promise.allSettled([
            (async () => {
                const t0 = Date.now();
                try {
                    const r = await pollClawAccounts(env, db, undefined, opts) || {};
                    const errors = Number(r.errors || 0);
                    await safeRecordTask(db, env, {
                        taskKey: 'bot_claw_poll',
                        taskGroup: 'minute_cron',
                        displayName: 'ClawBot 长轮询',
                        ok: errors === 0,
                        hasWork: errors > 0,
                        processedCount: Number(r.accounts || 0),
                        failedCount: errors,
                        durationMs: Date.now() - t0,
                        nowMs: scheduledMs,
                        summary: errors > 0 ? `轮询异常 accounts=${r.accounts} errors=${errors}` : `心跳正常 accounts=${r.accounts || 0}`,
                        error: errors > 0 ? (r.lastError || `轮询失败 ${errors} 个账号`) : null,
                        metrics: { accounts: r.accounts || 0, errors }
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
                        hasWork: processed > 0 || failed > 0,
                        processedCount: processed,
                        failedCount: failed,
                        durationMs: Date.now() - t0,
                        nowMs: scheduledMs,
                        summary: processed > 0 ? `处理=${processed}, 失败=${failed}` : '无待续跑任务',
                        error: failed > 0 ? `Agent 续跑失败 ${failed} 次` : null,
                        metrics: { processed, failed, skipped: Boolean(r.skipped) }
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
        return;
    }
    await runHourlyMaintenance(env, pollOptions);
}
