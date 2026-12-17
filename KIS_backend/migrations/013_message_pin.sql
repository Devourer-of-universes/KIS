-- Закрепление сообщений в чатах.
-- Повторное применение безопасно: все изменения идемпотентны.

ALTER TABLE messages
    ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE messages
    ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ;

ALTER TABLE messages
    ADD COLUMN IF NOT EXISTS pinned_by INTEGER REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_messages_pinned
    ON messages (chat_id, pinned_at DESC)
    WHERE is_pinned = true;
