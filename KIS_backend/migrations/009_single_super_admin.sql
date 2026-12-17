-- Системный администратор всегда один.
-- Флаг is_super_admin отличает системного администратора от обычных
-- администраторов (role_id = 1). Уникальный частичный индекс не даёт
-- создать второго системного администратора даже напрямую в БД.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_users_single_super_admin
    ON users (is_super_admin)
    WHERE is_super_admin = true;
