-- 015_schema_normalization.sql
-- Нормализация схемы: целостность ссылок, доменные ограничения,
-- уникальность имён и уборка избыточных индексов. Идемпотентно.
--
-- Часть таблиц (tasks, task_comments, user_files, message_reports) принадлежит
-- postgres, а приложение подключено под messenger_user с правом TRIGGER.
-- Для таких таблиц целостность обеспечивается триггерами вместо ALTER TABLE
-- (аналогично миграции 006). Если миграцию запускает владелец — ставятся
-- полноценные CONSTRAINT.

-- =====================================================
-- 1. Внешние ключи
-- =====================================================
DO $$
BEGIN
    IF (SELECT pg_get_userbyid(c.relowner) = current_user FROM pg_class c WHERE c.oid = 'task_comments'::regclass) THEN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'task_comments_task_id_fkey') THEN
            ALTER TABLE task_comments
                ADD CONSTRAINT task_comments_task_id_fkey
                FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE;
        END IF;
    END IF;
    IF (SELECT pg_get_userbyid(c.relowner) = current_user FROM pg_class c WHERE c.oid = 'user_files'::regclass) THEN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_files_folder_id_fkey') THEN
            ALTER TABLE user_files
                ADD CONSTRAINT user_files_folder_id_fkey
                FOREIGN KEY (folder_id) REFERENCES user_folders(id) ON DELETE CASCADE;
        END IF;
    END IF;
END $$;

-- Триггерный эквивалент FK для таблиц, принадлежащих postgres.
CREATE OR REPLACE FUNCTION trg_check_task_comment_parent()
RETURNS trigger AS $$
BEGIN
    IF NEW.task_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tasks WHERE id = NEW.task_id) THEN
        RAISE EXCEPTION 'Нет задачи с id=% для комментария', NEW.task_id USING ERRCODE = '23503';
    END IF;
    RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION trg_cascade_task_comments_on_delete()
RETURNS trigger AS $$
BEGIN
    DELETE FROM task_comments WHERE task_id = OLD.id;
    RETURN OLD;
END $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION trg_check_user_file_folder_parent()
RETURNS trigger AS $$
BEGIN
    IF NEW.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM user_folders WHERE id = NEW.folder_id) THEN
        RAISE EXCEPTION 'Нет папки с id=% для файла', NEW.folder_id USING ERRCODE = '23503';
    END IF;
    RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION trg_cascade_user_files_on_folder_delete()
RETURNS trigger AS $$
BEGIN
    DELETE FROM user_files WHERE folder_id = OLD.id;
    RETURN OLD;
END $$ LANGUAGE plpgsql;

-- CREATE OR REPLACE TRIGGER (PostgreSQL 14+) не требует владения таблицей,
-- в отличие от DROP TRIGGER: достаточно привилегии TRIGGER.
CREATE OR REPLACE TRIGGER trg_task_comments_fk
    BEFORE INSERT OR UPDATE ON task_comments
    FOR EACH ROW EXECUTE FUNCTION trg_check_task_comment_parent();

CREATE OR REPLACE TRIGGER trg_tasks_cascade_comments
    BEFORE DELETE ON tasks
    FOR EACH ROW EXECUTE FUNCTION trg_cascade_task_comments_on_delete();

CREATE OR REPLACE TRIGGER trg_user_files_fk
    BEFORE INSERT OR UPDATE ON user_files
    FOR EACH ROW EXECUTE FUNCTION trg_check_user_file_folder_parent();

CREATE OR REPLACE TRIGGER trg_user_folders_cascade_files
    BEFORE DELETE ON user_folders
    FOR EACH ROW EXECUTE FUNCTION trg_cascade_user_files_on_folder_delete();

-- =====================================================
-- 2. Доменные CHECK-ограничения (для таблиц во владении приложения)
-- =====================================================
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_documents_status') THEN
        ALTER TABLE documents ADD CONSTRAINT chk_documents_status
            CHECK (status IS NULL OR status IN (
                'draft', 'revision', 'on_approval', 'approved', 'signed', 'registered', 'archived', 'cancelled'
            )) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_documents_priority') THEN
        ALTER TABLE documents ADD CONSTRAINT chk_documents_priority
            CHECK (priority IS NULL OR priority IN ('low', 'normal', 'high', 'critical')) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_status') THEN
        ALTER TABLE users ADD CONSTRAINT chk_users_status
            CHECK (status IS NULL OR status IN ('active', 'blocked', 'inactive', 'deleted')) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_notifications_category') THEN
        ALTER TABLE notifications ADD CONSTRAINT chk_notifications_category
            CHECK (category IS NULL OR category IN ('system', 'message', 'admin', 'task', 'document', 'chat')) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_notifications_priority') THEN
        ALTER TABLE notifications ADD CONSTRAINT chk_notifications_priority
            CHECK (priority IS NULL OR priority IN ('low', 'normal', 'high', 'critical')) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_contacts_status') THEN
        ALTER TABLE contacts ADD CONSTRAINT chk_contacts_status
            CHECK (status IS NULL OR status IN ('pending', 'accepted', 'declined')) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_document_signatures_provider') THEN
        ALTER TABLE document_signatures ADD CONSTRAINT chk_document_signatures_provider
            CHECK (signature_provider IN ('internal', 'cryptopro')) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_document_signatures_verification_status') THEN
        ALTER TABLE document_signatures ADD CONSTRAINT chk_document_signatures_verification_status
            CHECK (verification_status IN ('not_checked', 'pending', 'valid', 'invalid', 'not_configured')) NOT VALID;
    END IF;
END $$;

ALTER TABLE documents VALIDATE CONSTRAINT chk_documents_status;
ALTER TABLE documents VALIDATE CONSTRAINT chk_documents_priority;
ALTER TABLE users VALIDATE CONSTRAINT chk_users_status;
ALTER TABLE notifications VALIDATE CONSTRAINT chk_notifications_category;
ALTER TABLE notifications VALIDATE CONSTRAINT chk_notifications_priority;
ALTER TABLE contacts VALIDATE CONSTRAINT chk_contacts_status;
ALTER TABLE document_signatures VALIDATE CONSTRAINT chk_document_signatures_provider;
ALTER TABLE document_signatures VALIDATE CONSTRAINT chk_document_signatures_verification_status;

-- CHECK-эквивалент для таблиц во владении postgres.
CREATE OR REPLACE FUNCTION trg_validate_task_status_priority()
RETURNS trigger AS $$
BEGIN
    IF NEW.status IS NOT NULL AND NEW.status NOT IN ('pending', 'in_progress', 'completed', 'cancelled') THEN
        RAISE EXCEPTION 'Недопустимый статус задачи: %', NEW.status USING ERRCODE = '23514';
    END IF;
    IF NEW.priority IS NOT NULL AND NEW.priority NOT IN ('low', 'medium', 'high', 'critical') THEN
        RAISE EXCEPTION 'Недопустимый приоритет задачи: %', NEW.priority USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION trg_validate_message_report_status()
RETURNS trigger AS $$
BEGIN
    IF NEW.status IS NULL OR NEW.status NOT IN ('open', 'reviewed', 'resolved', 'dismissed') THEN
        RAISE EXCEPTION 'Недопустимый статус жалобы: %', NEW.status USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE OR REPLACE TRIGGER trg_tasks_validate_status_priority
    BEFORE INSERT OR UPDATE ON tasks
    FOR EACH ROW EXECUTE FUNCTION trg_validate_task_status_priority();

CREATE OR REPLACE TRIGGER trg_message_reports_validate_status
    BEFORE INSERT OR UPDATE ON message_reports
    FOR EACH ROW EXECUTE FUNCTION trg_validate_message_report_status();

-- =====================================================
-- 3. Уникальность имён (без учёта регистра)
-- =====================================================
CREATE UNIQUE INDEX IF NOT EXISTS uniq_roles_name_lower ON roles (lower(name));
CREATE UNIQUE INDEX IF NOT EXISTS uniq_departments_name_parent_lower
    ON departments (lower(name), COALESCE(parent_department_id, 0));

-- 4. Индекс под внешний ключ user_files.folder_id (только если таблица во владении приложения).
DO $$
BEGIN
    IF (SELECT pg_get_userbyid(c.relowner) = current_user FROM pg_class c WHERE c.oid = 'user_files'::regclass) THEN
        CREATE INDEX IF NOT EXISTS idx_user_files_folder_id ON user_files (folder_id);
    END IF;
END $$;

-- 5. Удаление дублирующих индексов (те же колонки уже покрыты UNIQUE-индексами).
DROP INDEX IF EXISTS idx_numbering_type_period;
DROP INDEX IF EXISTS idx_document_types_code;
DROP INDEX IF EXISTS idx_system_settings_key;
DROP INDEX IF EXISTS idx_sessions_token;
DROP INDEX IF EXISTS idx_users_username;
