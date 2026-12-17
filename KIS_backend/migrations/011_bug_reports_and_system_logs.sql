-- =====================================================
-- 011: репорты тестировщиков и общий системный журнал
-- bug_reports   — ручные сообщения об ошибках с условиями,
--                 периодом, окружением и статусом разбора;
-- system_logs   — автоматический журнал ошибок и отклонённых
--                 запросов (сервер + клиент).
-- =====================================================

CREATE TABLE IF NOT EXISTS bug_reports (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    title VARCHAR(200) NOT NULL,
    description TEXT NOT NULL,
    steps TEXT,
    expected_result TEXT,
    actual_result TEXT,
    severity VARCHAR(20) NOT NULL DEFAULT 'medium',
    status VARCHAR(20) NOT NULL DEFAULT 'new',
    page_url TEXT,
    bug_started_at TIMESTAMPTZ,
    bug_ended_at TIMESTAMPTZ,
    environment JSONB,
    request_id VARCHAR(64),
    admin_comment TEXT,
    resolved_at TIMESTAMPTZ,
    resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_bug_reports_severity
        CHECK (severity IN ('low', 'medium', 'high', 'critical')),
    CONSTRAINT chk_bug_reports_status
        CHECK (status IN ('new', 'in_progress', 'fixed', 'rejected'))
);

CREATE INDEX IF NOT EXISTS idx_bug_reports_created_at ON bug_reports (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bug_reports_status ON bug_reports (status);
CREATE INDEX IF NOT EXISTS idx_bug_reports_severity ON bug_reports (severity);
CREATE INDEX IF NOT EXISTS idx_bug_reports_user ON bug_reports (user_id);

CREATE TABLE IF NOT EXISTS system_logs (
    id BIGSERIAL PRIMARY KEY,
    level VARCHAR(10) NOT NULL DEFAULT 'info',
    source VARCHAR(30) NOT NULL DEFAULT 'server',
    event VARCHAR(120) NOT NULL,
    message TEXT,
    details JSONB,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    request_id VARCHAR(64),
    method VARCHAR(10),
    path TEXT,
    status_code INTEGER,
    ip_address INET,
    user_agent TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_system_logs_level
        CHECK (level IN ('debug', 'info', 'warn', 'error')),
    CONSTRAINT chk_system_logs_source
        CHECK (source IN ('server', 'api', 'client', 'security', 'system'))
);

CREATE INDEX IF NOT EXISTS idx_system_logs_created_at ON system_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_system_logs_level ON system_logs (level);
CREATE INDEX IF NOT EXISTS idx_system_logs_source ON system_logs (source);
CREATE INDEX IF NOT EXISTS idx_system_logs_user ON system_logs (user_id);
