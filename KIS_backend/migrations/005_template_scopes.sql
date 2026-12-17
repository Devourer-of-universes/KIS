-- =====================================================
-- 005: области видимости шаблонов и права на общие шаблоны
-- personal    — личный шаблон владельца
-- department  — общий шаблон отдела
-- all         — общий для всех
-- restricted  — доступ по спискам пользователей/отделов/ролей (legacy document_templates)
-- =====================================================

-- ---------- document_templates ----------
ALTER TABLE document_templates
    ADD COLUMN IF NOT EXISTS scope VARCHAR(20),
    ADD COLUMN IF NOT EXISTS owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

UPDATE document_templates
SET owner_user_id = COALESCE(owner_user_id, created_by)
WHERE owner_user_id IS NULL;

UPDATE document_templates
SET scope = CASE
    WHEN access_mode = 'department' THEN 'department'
    WHEN access_mode IN ('role', 'users') THEN 'restricted'
    ELSE 'all'
END
WHERE scope IS NULL;

ALTER TABLE document_templates ALTER COLUMN scope SET DEFAULT 'personal';
UPDATE document_templates SET scope = 'personal' WHERE scope IS NULL;
ALTER TABLE document_templates ALTER COLUMN scope SET NOT NULL;

-- ---------- workflow_templates ----------
ALTER TABLE workflow_templates
    ADD COLUMN IF NOT EXISTS scope VARCHAR(20),
    ADD COLUMN IF NOT EXISTS owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL;

UPDATE workflow_templates
SET owner_user_id = COALESCE(owner_user_id, created_by)
WHERE owner_user_id IS NULL;

UPDATE workflow_templates SET scope = 'all' WHERE scope IS NULL;

ALTER TABLE workflow_templates ALTER COLUMN scope SET DEFAULT 'personal';
UPDATE workflow_templates SET scope = 'personal' WHERE scope IS NULL;
ALTER TABLE workflow_templates ALTER COLUMN scope SET NOT NULL;

-- ---------- Ограничения ----------
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_document_templates_scope') THEN
        ALTER TABLE document_templates
            ADD CONSTRAINT chk_document_templates_scope
            CHECK (scope IN ('personal', 'department', 'all', 'restricted')) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_workflow_templates_scope') THEN
        ALTER TABLE workflow_templates
            ADD CONSTRAINT chk_workflow_templates_scope
            CHECK (scope IN ('personal', 'department', 'all', 'restricted')) NOT VALID;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_document_templates_visibility
    ON document_templates (scope, department_id, owner_user_id);
CREATE INDEX IF NOT EXISTS idx_workflow_templates_visibility
    ON workflow_templates (scope, department_id, owner_user_id);

-- ---------- Права ролей ----------
-- Администратор: видит все шаблоны, создаёт отдельские и общие, управляет всеми.
UPDATE roles
SET permissions = jsonb_set(
        jsonb_set(
            jsonb_set(
                jsonb_set(COALESCE(permissions, '{}'::jsonb), '{templates}', COALESCE(permissions->'templates', '{}'::jsonb), true),
                '{templates,view_all}', 'true'::jsonb, true),
            '{templates,create_department}', 'true'::jsonb, true),
        '{templates,manage_all}', 'true'::jsonb, true)
WHERE name = 'admin';

-- Делопроизводитель: видит все, создаёт отдельские, но не управляет чужими личными/общими.
UPDATE roles
SET permissions = jsonb_set(
        jsonb_set(
            jsonb_set(
                jsonb_set(
                    jsonb_set(COALESCE(permissions, '{}'::jsonb), '{templates}', COALESCE(permissions->'templates', '{}'::jsonb), true),
                    '{templates,view}', 'true'::jsonb, true),
                '{templates,create}', 'true'::jsonb, true),
            '{templates,view_all}', 'true'::jsonb, true),
        '{templates,create_department}', 'true'::jsonb, true)
WHERE name = 'Делопроизводитель';
