-- Сессия завершается после часа без активности и продлевается при активности.
-- Применяем новое правило к уже открытым сессиям.

CREATE UNIQUE INDEX IF NOT EXISTS uniq_users_username_lower
    ON users (lower(username));

UPDATE sessions
SET expires_at = LEAST(
        COALESCE(expires_at, CURRENT_TIMESTAMP),
        COALESCE(last_activity, started_at, CURRENT_TIMESTAMP) + INTERVAL '1 hour'
    )
WHERE is_active = true
  AND (expires_at IS NULL
       OR expires_at > COALESCE(last_activity, started_at, CURRENT_TIMESTAMP) + INTERVAL '1 hour');
