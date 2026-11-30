-- Chillin 运维系统核心表结构（任务状态/执行历史/故障事件/QA/部署/备份与恢复演练/幂等防重放）

-- 1. 每个定时任务的当前聚合状态（单行，避免每分钟历史膨胀）
CREATE TABLE IF NOT EXISTS ops_task_state (
    task_key TEXT PRIMARY KEY,
    task_group TEXT NOT NULL,
    display_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'idle',
    last_run_at TEXT,
    last_heartbeat_at TEXT,
    last_success_at TEXT,
    last_failure_at TEXT,
    last_duration_ms INTEGER NOT NULL DEFAULT 0,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    last_error_fingerprint TEXT,
    last_error_summary TEXT,
    last_metrics_json TEXT,
    updated_at TEXT NOT NULL
);

-- 2. 有实际业务处理、异常或重要状态变化时的执行历史
CREATE TABLE IF NOT EXISTS ops_task_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_key TEXT NOT NULL,
    run_kind TEXT NOT NULL,
    status TEXT NOT NULL,
    processed_count INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    delivered_count INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    summary TEXT,
    error_fingerprint TEXT,
    details_json TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ops_task_runs_key_time ON ops_task_runs (task_key, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ops_task_runs_status_time ON ops_task_runs (status, created_at DESC);

-- 3. 独立运维事件与故障指纹聚合表
CREATE TABLE IF NOT EXISTS ops_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    task_key TEXT,
    severity TEXT NOT NULL DEFAULT 'error',
    fingerprint TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT,
    occurrence_count INTEGER NOT NULL DEFAULT 1,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    resolved_at TEXT,
    details_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_ops_events_fp_resolved ON ops_events (fingerprint, resolved_at);
CREATE INDEX IF NOT EXISTS idx_ops_events_last_seen ON ops_events (last_seen_at DESC);

-- 4. 跨仓库 QA 测试运行记录（保留同一 runId 的不同 runAttempt）
CREATE TABLE IF NOT EXISTS ops_qa_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    delivery_id TEXT NOT NULL UNIQUE,
    repository TEXT NOT NULL,
    workflow TEXT NOT NULL,
    run_id TEXT NOT NULL,
    run_attempt INTEGER NOT NULL DEFAULT 1,
    chillin_sha TEXT NOT NULL,
    qa_sha TEXT,
    status TEXT NOT NULL,
    conclusion TEXT,
    passed_count INTEGER,
    failed_count INTEGER,
    skipped_count INTEGER,
    summary TEXT,
    run_url TEXT,
    started_at TEXT,
    completed_at TEXT,
    received_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(repository, run_id, run_attempt)
);
CREATE INDEX IF NOT EXISTS idx_ops_qa_runs_sha ON ops_qa_runs (chillin_sha, updated_at DESC);

-- 5. Worker 部署结果记录（与实际运行状态分开存储）
CREATE TABLE IF NOT EXISTS ops_deployments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    delivery_id TEXT NOT NULL UNIQUE,
    repository TEXT NOT NULL,
    workflow TEXT NOT NULL,
    run_id TEXT NOT NULL,
    run_attempt INTEGER NOT NULL DEFAULT 1,
    chillin_sha TEXT NOT NULL,
    app_version TEXT NOT NULL,
    conclusion TEXT NOT NULL,
    summary TEXT,
    run_url TEXT,
    started_at TEXT,
    completed_at TEXT,
    received_at TEXT NOT NULL,
    UNIQUE(repository, run_id, run_attempt)
);
CREATE INDEX IF NOT EXISTS idx_ops_deployments_time ON ops_deployments (completed_at DESC, received_at DESC);

-- 6. 备份校验 / Restore Drill / Staging Restore 记录（严格区分真实校验与模拟演练）
CREATE TABLE IF NOT EXISTS ops_backup_checks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    delivery_id TEXT NOT NULL UNIQUE,
    check_type TEXT NOT NULL,
    status TEXT NOT NULL,
    backup_id TEXT,
    backup_created_at TEXT,
    app_version TEXT,
    chillin_sha TEXT,
    repository TEXT,
    workflow TEXT,
    run_id TEXT,
    run_attempt INTEGER,
    run_url TEXT,
    d1_ok INTEGER,
    r2_objects INTEGER,
    r2_verified INTEGER,
    r2_bytes INTEGER,
    sha256_ok INTEGER,
    is_complete INTEGER,
    is_simulated INTEGER NOT NULL DEFAULT 0,
    summary TEXT,
    started_at TEXT,
    completed_at TEXT,
    received_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ops_backup_checks_type_time ON ops_backup_checks (check_type, received_at DESC);

-- 7. 统一内部事件防重放与幂等表
CREATE TABLE IF NOT EXISTS ops_event_deliveries (
    delivery_id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    source TEXT NOT NULL,
    signature_key_id TEXT,
    payload_sha256 TEXT NOT NULL,
    received_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ops_event_deliveries_time ON ops_event_deliveries (received_at DESC);
