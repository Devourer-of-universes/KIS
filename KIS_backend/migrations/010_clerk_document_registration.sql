-- =====================================================
-- 010: регистрация документов — функция делопроизводителя
-- Документы не регистрируются сами: номер присваивает
-- делопроизводитель после согласования/подписания.
-- Роль получает просмотр всех документов и явное право
-- documents.register (проверяется на сервере).
-- =====================================================

UPDATE roles
SET permissions = jsonb_set(
        jsonb_set(
            jsonb_set(
                COALESCE(permissions, '{}'::jsonb),
                '{documents}',
                COALESCE(permissions->'documents', '{}'::jsonb),
                true),
            '{documents,view}',
            '"all"'::jsonb,
            true),
        '{documents,register}',
        'true'::jsonb,
        true)
WHERE name = 'Делопроизводитель';
