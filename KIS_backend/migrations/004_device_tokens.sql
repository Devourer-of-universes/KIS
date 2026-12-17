-- Регистрационные токены мобильных устройств для FCM.

CREATE TABLE IF NOT EXISTS device_tokens (
    id BIGSERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    platform TEXT NOT NULL DEFAULT 'android',
    token TEXT NOT NULL,
    app_version TEXT,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (user_id, token)
);

CREATE INDEX IF NOT EXISTS idx_device_tokens_user_active
    ON device_tokens (user_id) WHERE is_active = true;

GRANT SELECT, INSERT, UPDATE, DELETE ON device_tokens TO messenger_user;
GRANT USAGE, SELECT ON SEQUENCE device_tokens_id_seq TO messenger_user;
