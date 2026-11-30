#!/usr/bin/env node
/**
 * 隔离 Staging 环境真实恢复与验活脚本。
 * 严格限定目标为 chillin-db-staging (D1) 与 chillin-media-staging (R2)，
 * 绝不触碰生产 chillin-db / chillin-media。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { assertSafeR2Key, readManifest, safeResolve, verifyBackup } from './backup-kit.mjs';
import { queryD1Json } from './d1-export.mjs';
import { sendOpsEvent } from './ops-report.mjs';

const PROD_DB_ID = '59ad83a1-35f2-4e8c-b181-14d064627f1b';
const PROD_BUCKET = 'chillin-media';

const STAGING_DB_NAME = process.env.CHILLIN_STAGING_D1_NAME || 'chillin-db-staging';
const STAGING_DB_ID = process.env.CHILLIN_STAGING_D1_ID || 'd3e76cf6-e00b-4761-bcc5-0ebb9711ff72';
const STAGING_BUCKET = process.env.CHILLIN_STAGING_R2_BUCKET || 'chillin-media-staging';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function splitSqlStatements(sqlText) {
    const statements = [];
    let current = '';
    let inSingleQuote = false;
    let inLineComment = false;
    for (let i = 0; i < sqlText.length; i++) {
        const ch = sqlText[i];
        const next = sqlText[i + 1];
        if (inLineComment) {
            current += ch;
            if (ch === '\n') inLineComment = false;
            continue;
        }
        if (!inSingleQuote && ch === '-' && next === '-') {
            inLineComment = true;
            current += ch;
            continue;
        }
        if (ch === "'") {
            current += ch;
            if (inSingleQuote && next === "'") {
                current += next;
                i += 1;
            } else {
                inSingleQuote = !inSingleQuote;
            }
            continue;
        }
        if (!inSingleQuote && ch === ';') {
            const stmt = current.trim();
            if (stmt) statements.push(stmt + ';');
            current = '';
            continue;
        }
        current += ch;
    }
    const tail = current.trim();
    if (tail) statements.push(tail.endsWith(';') ? tail : tail + ';');
    return statements;
}

export function extractTableColumns(statements) {
    const map = new Map();
    for (const rawStmt of statements) {
        const stmt = rawStmt.replace(/^(?:\s*--[^\n]*\n)+/, '').trim();
        const m = stmt.match(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"([^"]+)"|([A-Za-z0-9_]+))\s*\(([\s\S]+)\)\s*;?$/i);
        if (!m) continue;
        const tableName = m[1] || m[2];
        const body = m[3];
        const cols = [];
        let depth = 0;
        let inQuote = false;
        let cur = '';
        for (let i = 0; i < body.length; i++) {
            const ch = body[i];
            const next = body[i + 1];
            if (ch === "'") {
                cur += ch;
                if (inQuote && next === "'") { cur += next; i++; }
                else inQuote = !inQuote;
                continue;
            }
            if (!inQuote) {
                if (ch === '(') depth++;
                else if (ch === ')') depth--;
                else if (ch === ',' && depth === 0) {
                    cols.push(cur.trim());
                    cur = '';
                    continue;
                }
            }
            cur += ch;
        }
        if (cur.trim()) cols.push(cur.trim());
        const colNames = [];
        for (const def of cols) {
            if (/^(CONSTRAINT|PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY)\b/i.test(def)) continue;
            const cm = def.match(/^(?:"([^"]+)"|([A-Za-z0-9_]+))\s+/);
            if (cm) colNames.push(cm[1] || cm[2]);
        }
        if (colNames.length) map.set(tableName, colNames);
    }
    return map;
}

function splitTopLevelValues(valuesBody) {
    const items = [];
    let depth = 0;
    let inQuote = false;
    let cur = '';
    for (let i = 0; i < valuesBody.length; i++) {
        const ch = valuesBody[i];
        const next = valuesBody[i + 1];
        if (ch === "'") {
            cur += ch;
            if (inQuote && next === "'") { cur += next; i++; }
            else inQuote = !inQuote;
            continue;
        }
        if (!inQuote) {
            if (ch === '(') depth++;
            else if (ch === ')') depth--;
            else if (ch === ',' && depth === 0) {
                items.push(cur.trim());
                cur = '';
                continue;
            }
        }
        cur += ch;
    }
    if (cur.trim()) items.push(cur.trim());
    return items;
}

function sliceSqlStringLiteral(literal, maxChunkBytes = 32 * 1024) {
    // literal starts and ends with '
    const inner = literal.slice(1, -1);
    const pieces = [];
    let cur = '';
    let curBytes = 0;
    for (let i = 0; i < inner.length; i++) {
        let token = inner[i];
        if (token === "'" && inner[i + 1] === "'") {
            token = "''";
            i += 1;
        }
        const tokenBytes = Buffer.byteLength(token, 'utf8');
        if (cur && curBytes + tokenBytes > maxChunkBytes) {
            pieces.push(`'${cur}'`);
            cur = token;
            curBytes = tokenBytes;
        } else {
            cur += token;
            curBytes += tokenBytes;
        }
    }
    pieces.push(`'${cur}'`);
    return pieces;
}

function sliceHexBlobLiteral(literal, maxChunkBytes = 24 * 1024) {
    // literal starts with X' or x' and ends with '
    const inner = literal.slice(2, -1);
    const step = Math.max(2, maxChunkBytes - (maxChunkBytes % 2));
    const pieces = [];
    for (let i = 0; i < inner.length; i += step) {
        pieces.push(inner.slice(i, i + step));
    }
    return pieces.length ? pieces : [''];
}

export function expandOversizedInsert(stmt, tableColsMap, maxStmtBytes = 64 * 1024) {
    if (Buffer.byteLength(stmt, 'utf8') <= maxStmtBytes) return [stmt];
    const clean = stmt.replace(/^(?:\s*--[^\n]*\n)+/, '').trim();
    const m = clean.match(
        /^INSERT\s+(?:OR\s+\w+\s+)?INTO\s+(?:"([^"]+)"|([A-Za-z0-9_]+))(?:\s*\(([^)]+)\))?\s+VALUES\s*\(([\s\S]+)\)\s*;?$/i
    );
    if (!m) return [stmt];
    const tableName = m[1] || m[2];
    const explicitCols = m[3]
        ? m[3].split(',').map((c) => c.trim().replace(/^"(.*)"$/, '$1').replace(/""/g, '"'))
        : null;
    const colNames = explicitCols || tableColsMap.get(tableName);
    if (!colNames) return [stmt];

    const values = splitTopLevelValues(m[4]);
    if (values.length !== colNames.length) return [stmt];

    const updates = [];
    const safeTable = `"${tableName.replace(/"/g, '""')}"`;
    const newValues = values.map((val, idx) => {
        if (Buffer.byteLength(val, 'utf8') <= 24 * 1024) {
            return val;
        }
        const safeCol = `"${colNames[idx].replace(/"/g, '""')}"`;
        if (/^[Xx]'[0-9A-Fa-f]*'$/.test(val)) {
            const pieces = sliceHexBlobLiteral(val, 24 * 1024);
            for (const hexPiece of pieces) {
                updates.push(
                    `UPDATE ${safeTable} SET ${safeCol} = unhex(hex(COALESCE(${safeCol}, X'')) || '${hexPiece}') WHERE rowid = (SELECT MAX(rowid) FROM ${safeTable});`
                );
            }
            return "X''";
        }
        if (val.startsWith("'") && val.endsWith("'")) {
            const pieces = sliceSqlStringLiteral(val, 24 * 1024);
            for (const piece of pieces) {
                updates.push(
                    `UPDATE ${safeTable} SET ${safeCol} = COALESCE(${safeCol}, '') || ${piece} WHERE rowid = (SELECT MAX(rowid) FROM ${safeTable});`
                );
            }
            return "''";
        }
        return val;
    });

    const colsClause = explicitCols
        ? ` (${explicitCols.map((c) => `"${c.replace(/"/g, '""')}"`).join(', ')})`
        : '';
    const baseInsert = `INSERT INTO ${safeTable}${colsClause} VALUES(${newValues.join(', ')});`;
    return [baseInsert, ...updates];
}

export function buildSqlChunks(sqlText, maxChunkBytes = 64 * 1024) {
    const rawStatements = splitSqlStatements(sqlText);
    const tableColsMap = extractTableColumns(rawStatements);
    const statements = [];
    for (const stmt of rawStatements) {
        if (/^PRAGMA\s+defer_foreign_keys\s*=/i.test(stmt)) continue;
        for (const expanded of expandOversizedInsert(stmt, tableColsMap, maxChunkBytes)) {
            statements.push(expanded);
        }
    }
    const chunks = [];
    let current = ['PRAGMA defer_foreign_keys=TRUE;'];
    let currentBytes = Buffer.byteLength(current[0], 'utf8');
    for (const stmt of statements) {
        const stmtBytes = Buffer.byteLength(stmt, 'utf8') + 1;
        if (current.length > 1 && currentBytes + stmtBytes > maxChunkBytes) {
            chunks.push(current.join('\n'));
            current = ['PRAGMA defer_foreign_keys=TRUE;', stmt];
            currentBytes = Buffer.byteLength(current[0], 'utf8') + stmtBytes;
        } else {
            current.push(stmt);
            currentBytes += stmtBytes;
        }
    }
    if (current.length > 1) chunks.push(current.join('\n'));
    return chunks;
}

function runWrangler(args, capture = false) {
    const env = { ...process.env };
    const bypass = '.r2.cloudflarestorage.com,cloudflarestorage.com';
    env.NO_PROXY = env.NO_PROXY ? env.NO_PROXY + ',' + bypass : bypass;
    env.no_proxy = env.no_proxy ? env.no_proxy + ',' + bypass : bypass;
    return execFileSync('npx', ['wrangler', ...args], {
        cwd: root,
        env,
        encoding: capture ? 'utf8' : undefined,
        stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
        shell: process.platform === 'win32'
    });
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
    const chunks = buildSqlChunks(sqlText);

    const stagingWrangler = (args, capture = false) => runWrangler([...args, '--config', stagingConfigPath], capture);

    // 清空 Staging D1：必须先 DROP memory_fts 虚表（SQLite 会自动清理 memory_fts_* 影子表，
    // 直接 DROP memory_fts_config 会触发 SQLITE_ERROR: table memory_fts_config may not be dropped）
    const existingTables = queryD1Json(
        stagingWrangler,
        'DB',
        '--remote',
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name"
    ).map((r) => String(r.name || '')).filter(Boolean);
    const virtualTables = existingTables.filter((n) => n === 'memory_fts');
    const normalTables = existingTables.filter((n) => n !== 'memory_fts' && !n.startsWith('memory_fts_'));
    const dropOrder = [...virtualTables, ...normalTables];
    if (dropOrder.length) {
        const resetPath = path.join(tmpDir, 'staging-reset.sql');
        const resetSql = 'PRAGMA foreign_keys=OFF;\n'
            + dropOrder.map((n) => `DROP TABLE IF EXISTS "${n.replace(/"/g, '""')}";`).join('\n')
            + '\n';
        fs.writeFileSync(resetPath, resetSql, 'utf8');
        stagingWrangler(['d1', 'execute', 'DB', '--remote', '--file', resetPath, '--yes']);
    }

    for (let idx = 0; idx < chunks.length; idx++) {
        const chunkPath = path.join(tmpDir, `staging-restore-${idx}.sql`);
        fs.writeFileSync(chunkPath, chunks[idx], 'utf8');
        console.log(`[staging-restore] 导入 D1 分片 ${idx + 1}/${chunks.length} (${(Buffer.byteLength(chunks[idx], 'utf8') / 1024).toFixed(1)} KB)`);
        stagingWrangler(['d1', 'execute', 'DB', '--remote', '--file', chunkPath]);
    }

    const probeOut = stagingWrangler([
        'd1', 'execute', 'DB', '--remote', '--json',
        '--command', 'SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM notes) AS notes, (SELECT COUNT(*) FROM weeklies) AS weeklies;'
    ], true);

    let countsText = '';
    try {
        const parsed = JSON.parse(probeOut);
        const row = parsed && parsed[0] && parsed[0].results && parsed[0].results[0];
        if (row) countsText = `users=${row.users}, notes=${row.notes}, weeklies=${row.weeklies}`;
    } catch { /* ignore JSON parse fallback */ }

    ok = true;
    summary = `Staging 真实恢复验证通过 (R2=${r2Objects.length} 个${countsText ? `, ${countsText}` : ''})`;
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
