-- =====================================================
-- Личные чаты: не более двух участников (включая "Избранное").
-- Убираем последствия уже возможных добавлений третьих лиц.
-- =====================================================

DELETE FROM chat_participants cp
USING (
    SELECT cp2.chat_id,
           cp2.user_id,
           ROW_NUMBER() OVER (
               PARTITION BY cp2.chat_id
               ORDER BY (cp2.user_id = c.created_by) DESC, cp2.joined_at ASC, cp2.user_id ASC
           ) AS rn
    FROM chat_participants cp2
    JOIN chats c ON c.id = cp2.chat_id
    WHERE c.is_group = false
) ranked
WHERE cp.chat_id = ranked.chat_id
  AND cp.user_id = ranked.user_id
  AND ranked.rn > 2;

CREATE OR REPLACE FUNCTION enforce_direct_chat_participant_limit()
RETURNS trigger AS $$
DECLARE
    chat_is_group boolean;
    participant_count integer;
BEGIN
    SELECT is_group INTO chat_is_group FROM chats WHERE id = NEW.chat_id;

    IF chat_is_group IS NULL OR chat_is_group = true THEN
        RETURN NEW;
    END IF;

    -- Сериализуем добавления в один чат, чтобы два параллельных запроса
    -- не обошли проверку лимита.
    PERFORM pg_advisory_xact_lock(NEW.chat_id::bigint);

    SELECT COUNT(*) INTO participant_count
    FROM chat_participants
    WHERE chat_id = NEW.chat_id;

    -- В BEFORE-триггере новой строки ещё нет в таблице:
    -- 2 существующих участника означают попытку добавить третьего.
    IF participant_count >= 2 THEN
        RAISE EXCEPTION 'В личный чат нельзя добавлять более двух участников'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_direct_chat_participant_limit ON chat_participants;
CREATE TRIGGER trg_direct_chat_participant_limit
    BEFORE INSERT ON chat_participants
    FOR EACH ROW EXECUTE FUNCTION enforce_direct_chat_participant_limit();
