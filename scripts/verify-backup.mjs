#!/usr/bin/env node
/**
 * 校验完整备份（D1 SQL + R2 每个对象的 size/SHA-256）。
 * 可用于计划任务、GitHub Actions 或恢复前手动检查。
 *
 * 用法：
 *   npm run backup:verify -- backups/full-<stamp>
 *   npm run backup:verify -- backups/full-<stamp> --json
 *   npm run backup:verify -- backups/full-<stamp> --allow-incomplete   # --no-r2 的清单
 *   npm run backup:verify -- backups/full-<stamp> --report-to-ops      # 可选：仅上报摘要到运维接口
 */
import fs from 'node:fs';
import path from 'node:path';
import { verifyBackup, formatBytes } from './backup-kit.mjs';
import { sendOpsEvent } from './ops-report.mjs';

const argv = process.argv.slice(2).filter((a) => a !== '--');
const target = argv.find((a) => !a.startsWith('--'));
const json = argv.includes('--json');
const allowIncomplete = argv.includes('--allow-incomplete');
const reportToOps = argv.includes('--report-to-ops');

if (!target) {
    console.error('用法：npm run backup:verify -- <backups/full-<时间戳>> [--json] [--allow-incomplete] [--report-to-ops]');
    process.exit(1);
}

const resolvedTarget = path.resolve(target);
const startedAt = new Date().toISOString();
const result = await verifyBackup(resolvedTarget, { strict: !allowIncomplete });
const completedAt = new Date().toISOString();

let opsReport = null;
if (reportToOps) {
    const opsUrl = process.env.CHILLIN_OPS_EVENTS_URL || '';
    const opsSecret = process.env.OPS_WEBHOOK_SECRET_BACKUP || process.env.CHILLIN_OPS_WEBHOOK_SECRET || '';
    let manifest = {};
    try {
        manifest = JSON.parse(fs.readFileSync(path.join(resolvedTarget, 'manifest.json'), 'utf8'));
    } catch { /* manifest 缺失时继续用基础摘要 */ }

    if (!opsUrl || !opsSecret) {
        opsReport = { skipped: true, reason: 'missing_credentials' };
    } else {
        try {
            const payload = {
                eventType: 'backup.verify.completed',
                backupId: path.basename(resolvedTarget),
                backupCreatedAt: manifest.createdAt || null,
                appVersion: manifest.appVersion || null,
                chillinSha: manifest.gitSha || null,
                conclusion: result.ok ? 'success' : 'failure',
                d1Ok: Boolean(result.stats && result.stats.d1Bytes > 0),
                r2Objects: Number((result.stats && result.stats.r2Objects) || 0),
                r2Verified: Number((result.stats && result.stats.r2Verified) || 0),
                r2Bytes: Number((result.stats && result.stats.r2Bytes) || 0),
                sha256Ok: Boolean(result.ok),
                isComplete: !allowIncomplete && result.ok,
                startedAt,
                completedAt,
                summary: result.ok
                    ? `真实备份校验通过: D1=${formatBytes((result.stats && result.stats.d1Bytes) || 0)}, R2=${(result.stats && result.stats.r2Verified) || 0}/${(result.stats && result.stats.r2Objects) || 0}`
                    : (result.errors || []).slice(0, 3).join('; ') || '备份校验失败'
            };
            opsReport = await sendOpsEvent({ url: opsUrl, secret: opsSecret, keyId: 'backup', payload });
        } catch (err) {
            opsReport = { ok: false, error: err && err.message ? err.message : String(err) };
            if (!json) {
                console.warn('[verify] 运维上报失败（不影响本地校验结论）:', opsReport.error);
            }
        }
    }
}

if (json) {
    console.log(JSON.stringify({
        ok: result.ok,
        root: result.root,
        errors: result.errors,
        warnings: result.warnings,
        stats: result.stats,
        ...(reportToOps ? { opsReport } : {})
    }, null, 2));
} else {
    console.log('[verify] ' + (result.ok ? 'OK' : 'FAILED') + ' ' + result.root);
    console.log('[verify] D1=' + formatBytes(result.stats.d1Bytes || 0)
        + ' R2=' + (result.stats.r2Objects || 0) + ' 个 / ' + formatBytes(result.stats.r2Bytes || 0)
        + '（已校验 ' + (result.stats.r2Verified || 0) + '，跳过 ' + (result.stats.r2Skipped || 0) + '）');
    for (const warning of result.warnings || []) console.warn('[verify] warning: ' + warning);
    for (const error of (result.errors || []).slice(0, 30)) console.error('[verify] error: ' + error);
    if ((result.errors || []).length > 30) console.error('[verify] … 还有 ' + (result.errors.length - 30) + ' 条错误');
}
process.exit(result.ok ? 0 : 1);
