-- =====================================================
-- Доставка уведомлений из основной системы в онлайн-клиенты.
-- Любая INSERT в notifications отправляет событие в канал PostgreSQL,
-- сервер слушает его и ретранслирует активным WebSocket-сессиям.
-- =====================================================

CREATE OR REPLACE FUNCTION notify_new_notification()
RETURNS trigger AS $$
BEGIN
    PERFORM pg_notify('kis_notifications', json_build_object(
        'id', NEW.id,
        'user_id', NEW.user_id,
        'title', NEW.title,
        'content', NEW.content,
        'category', NEW.category,
        'priority', NEW.priority,
        'link_type', NEW.link_type,
        'link_id', NEW.link_id,
        'is_global', NEW.is_global,
        'created_at', NEW.created_at
    )::text);
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_notifications_realtime ON notifications;
CREATE TRIGGER trg_notifications_realtime
    AFTER INSERT ON notifications
    FOR EACH ROW EXECUTE FUNCTION notify_new_notification();
