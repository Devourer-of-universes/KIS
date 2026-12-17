-- =====================================================
-- Миграция безопасности (только runtime-копия KIS_backend)
-- =====================================================

-- Подписи документов: HMAC-значение и отпечаток подписанных данных
ALTER TABLE document_signatures
    ADD COLUMN IF NOT EXISTS payload_hash VARCHAR(128),
    ADD COLUMN IF NOT EXISTS signature_value TEXT;

CREATE INDEX IF NOT EXISTS idx_document_signatures_signature
    ON document_signatures(signature_value);

-- Сессии: ускоряем проверку активных токенов
CREATE INDEX IF NOT EXISTS idx_sessions_user_active
    ON sessions(user_id, is_active, expires_at);

-- Аудит: запрещаем UPDATE/DELETE для всех приложений, включая владельца таблицы
CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'audit_logs is immutable';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
    BEFORE UPDATE OR DELETE ON audit_logs
    FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();
