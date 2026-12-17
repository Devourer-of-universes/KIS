-- =====================================================
-- 007: отдельное право на создание общих (company-wide) шаблонов
-- Позволяет выдавать создание общих шаблонов, не давая управление чужими.
-- =====================================================

UPDATE roles
SET permissions = jsonb_set(
        jsonb_set(
            COALESCE(permissions, '{}'::jsonb),
            '{templates}',
            COALESCE(permissions->'templates', '{}'::jsonb),
            true),
        '{templates,create_all}',
        'true'::jsonb,
        true)
WHERE name IN ('admin', 'Делопроизводитель');
