#!/usr/bin/env node
/**
 * 隔离 Staging 环境真实恢复与验活脚本（无 SQL 文本切分方案）。
 *
 * 原理：
 * 1. 先在本地 node:sqlite 内存库完整执行备份 SQL（无 100KB 语句上限，顺带验证备份可恢复）。
 * 2. 清空并重建 chillin-db-staging 的表/索引/视图结构（DDL 体积很小，直接执行）。
 * 3. 逐表读取内存库数据，通过 Cloudflare D1 HTTP API 参数化绑定（params）批量写入 Staging，
 *    SQL 语句本身仅数十字节，彻底消除 SQLITE_TOOBIG，不拆行、不拼字符串。
 * 4. 最后补建触发器、重建 FTS5 索引并抽查核心表行数。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { assertSafeR2Key, readManifest, safeResolve, verifyBackup } from './backup-kit.mjs';
import { sendOpsEvent } from './ops-report.mjs';

const PROD_DB_ID = '59ad83a1-35f2-4e8c-b181-14d064627f1b';
const PROD_BUCKET = 'chillin-media';

const STAGING_DB_NAME = process.env.CHILLIN_STAGING_D1_NAME || 'chillin-db-staging';
const STAGING_DB_ID = process.env.CHILLIN_STAGING_D1_ID || 'd3e76cf6-e00b-4761-bcc5-0ebb9711ff72';
const STAGING_BUCKET = process.env.CHILLIN_STAGING_R2_BUCKET || 'chillin-media-staging';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runWrangler(args, capture = false) {
    const env = { ...process.env };
    const bypass = '.r2.cloudflarestorage.com,cloudflarestorage.com';
    env.NO_PROXY = env.NO_PROXY ? env.NO_PROXY + ',' + bypass : bypass;
    env.no_proxy = env.no_proxy ? env.no_proxy + ',' + bypass : bypass;
    const bin = path.join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
    const localBin = fs.existsSync(bin);
    return execFileSync(localBin ? process.execPath : 'npx', localBin ? [bin, ...args] : ['wrangler', ...args], {
        cwd: root,
        env,
        encoding: capture ? 'utf8' : undefined,
        stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
        shell: !localBin && process.platform === 'win32'
    });
}

function createD1HttpClient({ accountId, databaseId, apiToken, fetchImpl = fetch }) {
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
    return async function queryD1(sql, params = []) {
        let lastErr;
        for (let attempt = 1; attempt <= 3; attempt++) {
            try {
                const res = await fetchImpl(endpoint, {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${apiToken}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ sql, params })
                });
                const data = await res.json().catch(() => null);
                if (!res.ok || !data || data.success === false) {
                    const msg = data && data.errors && data.errors[0]
                        ? `${data.errors[0].message} [code: ${data.errors[0].code}]`
                        : `HTTP ${res.status}`;
                    throw new Error(`D1 API error: ${msg}`);
                }
                const first = Array.isArray(data.result) ? data.result[0] : data.result;
                return (first && first.results) || [];
            } catch (err) {
                lastErr = err;
                const transient = /7500|internal error|ECONNRESET|ETIMEDOUT|502|503|504/i.test(String(err && err.message));
                if (!transient || attempt === 3) throw err;
                await new Promise((r) => setTimeout(r, attempt * 2000));
            }
        }
        throw lastErr;
    };
}

/**
 * 通过本地 node:sqlite 解析备份 SQL，并用参数化查询写入目标 D1。
 * 彻底避免裸 SQL 文本拼接引起的 SQLITE_TOOBIG。
 */
export async function restoreSqlToD1Parameterized({ sqlText, queryD1, execDdlFile }) {
    const localDb = new DatabaseSync(':memory:');
    try {
        localDb.exec(sqlText);

        const schemaRows = localDb.prepare(
            "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'memory_fts_%' ORDER BY CASE type WHEN 'table' THEN 1 WHEN 'index' THEN 2 WHEN 'view' THEN 3 WHEN 'trigger' THEN 4 ELSE 5 END, name"
        ).all();

        const dataTables = localDb.prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'memory_fts_%' AND UPPER(sql) NOT LIKE 'CREATE VIRTUAL TABLE%' ORDER BY name"
        ).all().map((r) => String(r.name));

        // 1. 清空目标库（先删 memory_fts 虚表，避免直接 DROP memory_fts_config 报错）
        const existing = await queryD1(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name"
        );
        const existingNames = existing.map((r) => String(r.name || '')).filter(Boolean);
        const dropOrder = [
            ...existingNames.filter((n) => n === 'memory_fts'),
            ...existingNames.filter((n) => n !== 'memory_fts' && !n.startsWith('memory_fts_'))
        ];
        if (dropOrder.length) {
            const resetSql = 'PRAGMA foreign_keys=OFF;\n'
                + dropOrder.map((n) => `DROP TABLE IF EXISTS "${n.replace(/"/g, '""')}";`).join('\n')
                + '\n';
            await execDdlFile('staging-reset.sql', resetSql);
        }

        // 2. 先建表/索引/视图（触发器延后到数据导入完成后再建）
        const preDataDdl = schemaRows
            .filter((r) => r.type !== 'trigger')
            .map((r) => {
                const s = String(r.sql || '').trim();
                return s.endsWith(';') ? s : s + ';';
            })
            .join('\n');
        if (preDataDdl) {
            await execDdlFile('staging-schema.sql', preDataDdl + '\n');
        }

        // 3. 逐表用参数化绑定写入数据（SQL 语句本身极短，无 100KB 语句上限）
        let totalRows = 0;
        for (const table of dataTables) {
            const safeTable = `"${table.replace(/"/g, '""')}"`;
            const cols = localDb.prepare(`SELECT name FROM pragma_table_info('${table.replace(/'/g, "''")}') ORDER BY cid`).all()
                .map((c) => String(c.name));
            if (!cols.length) continue;

            const rows = localDb.prepare(`SELECT * FROM ${safeTable}`).all();
            if (!rows.length) continue;

            const safeCols = cols.map((c) => `"${c.replace(/"/g, '""')}"`).join(', ');
            for (const row of rows) {
                const placeholders = [];
                const params = [];
                for (const col of cols) {
                    const val = row[col];
                    if (val instanceof Uint8Array) {
                        placeholders.push('unhex(?)');
                        params.push(Buffer.from(val).toString('hex'));
                    } else {
                        placeholders.push('?');
                        params.push(val === undefined ? null : val);
                    }
                }
                const insertSql = `INSERT INTO ${safeTable} (${safeCols}) VALUES (${placeholders.join(', ')});`;
                await queryD1(insertSql, params);
                totalRows += 1;
            }
        }

        // 4. 补建触发器并重建 FTS5 索引
        const triggerDdl = schemaRows
            .filter((r) => r.type === 'trigger')
            .map((r) => {
                const s = String(r.sql || '').trim();
                return s.endsWith(';') ? s : s + ';';
            })
            .join('\n');
        if (triggerDdl) {
            await execDdlFile('staging-triggers.sql', triggerDdl + '\n');
        }

        const hasFts = schemaRows.some((r) => r.name === 'memory_fts');
        if (hasFts) {
            await queryD1("INSERT INTO memory_fts(memory_fts) VALUES('rebuild')");
        }

        return { tables: dataTables.length, rows: totalRows };
    } finally {
        localDb.close();
    }
}

async function main() {
    if (STAGING_DB_ID === PROD_DB_ID || STAGING_BUCKET === PROD_BUCKET || STAGING_DB_NAME === 'chillin-db') {
        console.error('[staging-restore] 拒绝执行：目标指向生产环境资源');
        process.exit(1);
    }
    const backupDir = process.argv.slice(2).find((a) => !a.startsWith('--'));
    if (!backupDir || !fs.existsSync(backupDir)) {
        console.error('用法：node scripts/staging-restore.mjs <backups/full-dir>');
        process.exit(1);
    }

    const accountId = (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
    const apiToken = (process.env.CLOUDFLARE_API_TOKEN || '').trim();
    if (!accountId || !apiToken) {
        console.error('[staging-restore] 缺少 CLOUDFLARE_ACCOUNT_ID 或 CLOUDFLARE_API_TOKEN');
        process.exit(1);
    }

    const startedAt = new Date().toISOString();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chillin-staging-restore-'));
    const stagingConfigPath = path.join(tmpDir, 'wrangler.staging.toml');

    let ok = false;
    let summary = '';
    let manifest = {};
    let checkStats = {};

    try {
        manifest = await readManifest(backupDir);
        const check = await verifyBackup(backupDir, { strict: true });
        checkStats = check.stats || {};
        if (!check.ok) {
            throw new Error('备份校验失败: ' + (check.errors || []).slice(0, 3).join('; '));
        }

        fs.writeFileSync(stagingConfigPath, [
            'name = "chillin-staging-restore"',
            'compatibility_date = "2026-10-01"',
            '',
            '[[d1_databases]]',
            'binding = "DB"',
            `database_name = "${STAGING_DB_NAME}"`,
            `database_id = "${STAGING_DB_ID}"`,
            '',
            '[[r2_buckets]]',
            'binding = "MEDIA"',
            `bucket_name = "${STAGING_BUCKET}"`,
            ''
        ].join('\n'), 'utf8');

        const backupRoot = check.root;
        const r2Objects = ((manifest.r2 && manifest.r2.objects) || []).filter((r) => (r.status || 'ok') === 'ok');
        for (const item of r2Objects) {
            const key = assertSafeR2Key(item.key);
            const file = safeResolve(backupRoot, item.path || ('r2/' + key));
            runWrangler([
                'r2', 'object', 'put', `${STAGING_BUCKET}/${key}`,
                '--file', file,
                '--content-type', item.mime || 'application/octet-stream',
                '--remote'
            ]);
        }

        const d1File = safeResolve(backupRoot, manifest.d1.file);
        const rawSql = fs.readFileSync(d1File);
        const sqlText = /\.gz$/i.test(d1File) ? zlib.gunzipSync(rawSql).toString('utf8') : rawSql.toString('utf8');

        const queryD1 = createD1HttpClient({ accountId, databaseId: STAGING_DB_ID, apiToken });
        const execDdlFile = async (filename, content) => {
            const p = path.join(tmpDir, filename);
            fs.writeFileSync(p, content, 'utf8');
            runWrangler(['d1', 'execute', 'DB', '--remote', '--file', p, '--yes', '--config', stagingConfigPath]);
        };

        const restored = await restoreSqlToD1Parameterized({ sqlText, queryD1, execDdlFile });
        const probeRows = await queryD1(
            'SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM notes) AS notes, (SELECT COUNT(*) FROM weeklies) AS weeklies'
        );
        const row = probeRows && probeRows[0];
        const countsText = row ? `users=${row.users}, notes=${row.notes}, weeklies=${row.weeklies}` : '';

        ok = true;
        summary = `Staging 真实恢复验证通过 (R2=${r2Objects.length} 个, D1=${restored.tables} 表/${restored.rows} 行${countsText ? `, ${countsText}` : ''})`;
        console.log('[staging-restore] ' + summary);
    } catch (err) {
        ok = false;
        summary = err && err.message ? err.message : String(err);
        console.error('[staging-restore] 失败:', summary);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    const opsUrl = (process.env.CHILLIN_OPS_EVENTS_URL || '').trim();
    const opsSecret = (process.env.OPS_WEBHOOK_SECRET_STAGING || '').trim();
    if (opsUrl && opsSecret) {
        try {
            await sendOpsEvent({
                url: opsUrl,
                secret: opsSecret,
                keyId: 'staging',
                payload: {
                    eventType: 'staging.restore.completed',
                    repository: process.env.GITHUB_REPOSITORY || '2089700996jy-del/chillin',
                    workflow: process.env.GITHUB_WORKFLOW || 'Staging Restore',
                    runId: process.env.GITHUB_RUN_ID || '',
                    runAttempt: Number(process.env.GITHUB_RUN_ATTEMPT || 1) || 1,
                    backupId: path.basename(path.resolve(backupDir)),
                    backupCreatedAt: manifest.createdAt || null,
                    appVersion: manifest.appVersion || null,
                    chillinSha: manifest.gitSha || (process.env.GITHUB_SHA || null),
                    conclusion: ok ? 'success' : 'failure',
                    d1Ok: ok,
                    r2Objects: Number(checkStats.r2Objects || 0),
                    r2Verified: Number(checkStats.r2Verified || 0),
                    r2Bytes: Number(checkStats.r2Bytes || 0),
                    sha256Ok: ok,
                    isComplete: ok,
                    startedAt,
                    completedAt: new Date().toISOString(),
                    runUrl: (process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID)
                        ? `${process.env.GITHUB_SERVER_URL || 'https://github.com'}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
                        : '',
                    summary
                }
            });
            console.log('[staging-restore] 已上报运维事件');
        } catch (reportErr) {
            console.error('[staging-restore] 上报运维事件失败:', reportErr && reportErr.message ? reportErr.message : reportErr);
        }
    }

    if (!ok) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch((err) => {
        console.error('[staging-restore] 未捕获异常:', err && err.message ? err.message : err);
        process.exit(1);
    });
}
