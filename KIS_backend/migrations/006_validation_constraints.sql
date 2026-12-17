-- =====================================================
-- 006: защита от некорректных дат и прогресса на уровне БД
-- Для users/documents используются CHECK-ограничения (таблицы принадлежат
-- приложению). Для tasks используется BEFORE INSERT/UPDATE триггер, потому
-- что таблица может принадлежать другому владельцу, а приложению выдано
-- право TRIGGER. Ограничения не ломают уже существующие записи.
-- =====================================================

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_birthday_past') THEN
        ALTER TABLE users
            ADD CONSTRAINT chk_users_birthday_past
            CHECK (birthday IS NULL OR birthday <= CURRENT_DATE) NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_documents_reg_date_not_future') THEN
        ALTER TABLE documents
            ADD CONSTRAINT chk_documents_reg_date_not_future
            CHECK (reg_date IS NULL OR reg_date <= CURRENT_DATE) NOT VALID;
    END IF;
END $$;

CREATE OR REPLACE FUNCTION validate_task_dates_and_progress()
RETURNS trigger AS $$
BEGIN
    IF NEW.start_date IS NOT NULL AND NEW.due_date IS NOT NULL AND NEW.start_date > NEW.due_date THEN
        RAISE EXCEPTION 'Дата начала не может быть позже срока выполнения' USING ERRCODE = '23514';
    END IF;

    IF NEW.progress IS NOT NULL AND (NEW.progress < 0 OR NEW.progress > 100) THEN
        RAISE EXCEPTION 'Прогресс должен быть от 0 до 100' USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgrelid = 'tasks'::regclass
          AND tgname = 'trg_tasks_validate_dates_progress'
          AND NOT tgisinternal
    ) THEN
        EXECUTE 'CREATE TRIGGER trg_tasks_validate_dates_progress
                 BEFORE INSERT OR UPDATE ON tasks
                 FOR EACH ROW EXECUTE FUNCTION validate_task_dates_and_progress()';
    END IF;
END $$;