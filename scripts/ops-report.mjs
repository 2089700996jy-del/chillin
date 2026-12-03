#!/usr/bin/env node
/**
 * 统一运维事件 HMAC-SHA256 签名与上报工具。
 * 供 GitHub Actions（deploy-worker / restore-drill）与本地 CLI（backup:verify --report-to-ops）共用。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function signOpsPayload({ secret, timestamp, deliveryId, rawBody }) {
    const mac = crypto
        .createHmac('sha256', secret)
        .update(`${timestamp}.${deliveryId}.${rawBody}`)
        .digest('hex');
    return `sha256=${mac}`;
}

export async function sendOpsEvent({ url, secret, keyId, payload, fetchImpl = fetch, deliveryId }) {
    if (!url || !secret) {
        return { ok: false, skipped: true, reason: 'missing_credentials' };
    }
    const ts = String(Math.floor(Date.now() / 1000));
    const id = deliveryId || `cli-${ts}-${crypto.randomUUID()}`;
    const rawBody = JSON.stringify({ schemaVersion: 1, ...payload });
    const sig = signOpsPayload({ secret, timestamp: ts, deliveryId: id, rawBody });

    const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Chillin-Event-Timestamp': ts,
            'X-Chillin-Delivery-Id': id,
            'X-Chillin-Signature': sig,
            'X-Chillin-Key-Id': keyId || 'cli'
        },
        body: rawBody
    });

    const text = await res.text().catch(() => '');
    if (!res.ok) {
        throw new Error(`Ops report failed: HTTP ${res.status} ${text.slice(0, 200)}`);
    }
    let data = null;
    try { data = JSON.parse(text); } catch { data = { ok: true }; }
    return { ok: true, deliveryId: id, data };
}

function readPackageVersion() {
    try {
        const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
        const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
        return pkg.version || 'unknown';
    } catch {
        return 'unknown';
    }
}

function writeGithubOutput(status, reason = '') {
    const outFile = process.env.GITHUB_OUTPUT;
    if (!outFile) return;
    try {
        const cleanReason = String(reason || '').replace(/[\r\n]+/g, ' ').slice(0, 300);
        fs.appendFileSync(outFile, `ops_status=${status}\nops_reason=${cleanReason}\n`, 'utf8');
    } catch { /* ignore */ }
}

async function runCli() {
    const args = process.argv.slice(2);
    const getArg = (name) => {
        const idx = args.indexOf(name);
        return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : '';
    };
    const eventType = getArg('--event-type');
    const keyId = getArg('--key-id') || 'ci';
    const url = (process.env.CHILLIN_OPS_EVENTS_URL || '').trim();
    const secret = (process.env.CHILLIN_OPS_WEBHOOK_SECRET || '').trim();
    const isCi = process.env.GITHUB_ACTIONS === 'true';

    if (!eventType) {
        writeGithubOutput('failed', 'Missing --event-type');
        console.error('Missing --event-type');
        process.exit(1);
    }
    if (!url || !secret) {
        const missing = [!url && 'CHILLIN_OPS_EVENTS_URL', !secret && 'CHILLIN_OPS_WEBHOOK_SECRET'].filter(Boolean).join(', ');
        const reason = `Missing ops credentials (${missing})`;
        writeGithubOutput('unconfigured', reason);
        if (isCi) {
            console.error(`::error::[ops-report] ${reason} for ${eventType}; refusing silent pass in GitHub Actions.`);
            process.exit(1);
        }
        console.log(`[ops-report] UNCONFIGURED (local dev): ${reason}; skipped ${eventType}.`);
        return;
    }

    const conclusion = (getArg('--conclusion') || 'unknown').toLowerCase();
    const sha = (process.env.GITHUB_SHA || '').trim();
    const repo = process.env.GITHUB_REPOSITORY || '';
    const workflow = process.env.GITHUB_WORKFLOW || '';
    const runId = process.env.GITHUB_RUN_ID || '';
    const runAttempt = Number(process.env.GITHUB_RUN_ATTEMPT || 1) || 1;
    const serverUrl = process.env.GITHUB_SERVER_URL || 'https://github.com';
    const runUrl = repo && runId ? `${serverUrl}/${repo}/actions/runs/${runId}` : '';

    const payload = {
        eventType,
        repository: repo,
        workflow,
        runId,
        runAttempt,
        chillinSha: sha,
        appVersion: readPackageVersion(),
        conclusion,
        summary: getArg('--summary') || `${workflow || eventType}: ${conclusion}`,
        startedAt: getArg('--started-at') || undefined,
        completedAt: new Date().toISOString(),
        runUrl
    };

    try {
        const res = await sendOpsEvent({ url, secret, keyId, payload });
        writeGithubOutput('sent', `deliveryId=${res.deliveryId}`);
        console.log(`[ops-report] sent ${eventType} deliveryId=${res.deliveryId}`);
    } catch (err) {
        const reason = err && err.message ? err.message : String(err);
        writeGithubOutput('failed', reason);
        throw err;
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    runCli().catch((err) => {
        console.error('[ops-report] error:', err && err.message ? err.message : err);
        process.exit(1);
    });
}
