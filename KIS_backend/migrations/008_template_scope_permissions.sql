-- =====================================================
-- 008: Разделение прав на общие шаблоны
-- Документы/процессы: admin + Делопроизводитель
-- Задачи: только admin (или роль с templates.create_all_tasks)
-- Legacy templates.create_all остаётся алиасом для документов.
-- =====================================================

UPDATE roles
SET permissions = jsonb_set(
        jsonb_set(
            COALESCE(permissions, '{}'::jsonb),
            '{templates}',
            COALESCE(permissions->'templates', '{}'::jsonb),
            true),
        '{templates,create_all_documents}',
        'true'::jsonb,
        true)
WHERE name IN ('admin', 'Делопроизводитель');

UPDATE roles
SET permissions = jsonb_set(
        jsonb_set(
            COALESCE(permissions, '{}'::jsonb),
            '{templates}',
            COALESCE(permissions->'templates', '{}'::jsonb),
            true),
        '{templates,create_all_tasks}',
        'true'::jsonb,
        true)
WHERE name = 'admin';
