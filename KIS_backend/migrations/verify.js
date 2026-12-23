// Проверка применения миграций безопасности.
require('dotenv').config();
const { Client } = require('pg');

async function main() {
    const client = new Client({
        host: process.env.DB_HOST || 'localhost',
        port: Number(process.env.DB_PORT || 5432),
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME
    });
    await client.connect();
    try {
        const columns = await client.query(
            `SELECT column_name FROM information_schema.columns
             WHERE table_name = 'document_signatures'
               AND column_name IN ('payload_hash', 'signature_value')`
        );
        const trigger = await client.query(
            `SELECT tgname FROM pg_trigger
             WHERE tgrelid = 'audit_logs'::regclass AND tgname = 'trg_audit_logs_immutable'`
        );
        const chatTrigger = await client.query(
            `SELECT tgname FROM pg_trigger
             WHERE tgrelid = 'chat_participants'::regclass
               AND tgname = 'trg_direct_chat_participant_limit'
               AND NOT tgisinternal`
        );
        const notificationTrigger = await client.query(
            `SELECT tgname FROM pg_trigger
             WHERE tgrelid = 'notifications'::regclass
               AND tgname = 'trg_notifications_realtime'
               AND NOT tgisinternal`
        );
        const deviceTokensTable = await client.query(
            `SELECT 1 FROM information_schema.tables
             WHERE table_schema = 'public' AND table_name = 'device_tokens'`
        );
        const templateColumns = await client.query(
            `SELECT table_name, COUNT(*)::int AS cnt FROM information_schema.columns
             WHERE table_schema = 'public'
               AND table_name IN ('document_templates', 'workflow_templates')
               AND column_name IN ('scope', 'owner_user_id')
             GROUP BY table_name`
        );
        const taskDateTrigger = await client.query(
            `SELECT tgname FROM pg_trigger
             WHERE tgrelid = 'tasks'::regclass
               AND tgname = 'trg_tasks_validate_dates_progress'
               AND NOT tgisinternal`
        );
        const constraints = await client.query(
            `SELECT conname FROM pg_constraint
             WHERE conname IN (
                 'chk_users_birthday_past',
                 'chk_documents_reg_date_not_future',
                 'chk_document_templates_scope'
             )`
        );
        const createAllDocumentsPermission = await client.query(
            `SELECT name FROM roles
             WHERE name IN ('Суперадминистратор', 'Администратор', 'Делопроизводитель', 'admin')
               AND (permissions->'templates'->>'create_all_documents' = 'true'
                    OR permissions->'templates'->>'create_all' = 'true')`
        );
        const createAllTasksPermission = await client.query(
            `SELECT name FROM roles
             WHERE name IN ('Суперадминистратор', 'Администратор', 'admin')
               AND permissions->'templates'->>'create_all_tasks' = 'true'`
        );
        const clerkRegistrationPermission = await client.query(
            `SELECT name FROM roles
             WHERE name = 'Делопроизводитель'
               AND permissions->'documents'->>'view' = 'all'
               AND permissions->'documents'->>'register' = 'true'`
        );
        const observabilityTables = await client.query(
            `SELECT table_name FROM information_schema.tables
             WHERE table_schema = 'public'
               AND table_name IN ('bug_reports', 'system_logs')`
        );
        const observabilityColumns = await client.query(
            `SELECT table_name, COUNT(*)::int AS cnt
             FROM information_schema.columns
             WHERE table_schema = 'public'
               AND table_name = 'bug_reports'
               AND column_name IN ('bug_started_at', 'bug_ended_at', 'environment', 'severity', 'status')
             GROUP BY table_name`
        );
        const observabilityIndexes = await client.query(
            `SELECT indexname FROM pg_indexes
             WHERE schemaname = 'public'
               AND indexname IN ('idx_bug_reports_created_at', 'idx_system_logs_created_at')`
        );
        const uniqueUsernameIndex = await client.query(
            `SELECT indexname FROM pg_indexes
             WHERE schemaname = 'public'
               AND indexname = 'uniq_users_username_lower'`
        );
        const templateScopesOk = templateColumns.rows.length === 2 &&
            templateColumns.rows.every(r => r.cnt === 2);
        const createAllOk = createAllDocumentsPermission.rows.length >= 2 &&
            createAllTasksPermission.rows.length >= 1;
        const clerkRegistrationOk = clerkRegistrationPermission.rows.length >= 1;
        const observabilityOk = observabilityTables.rows.length === 2 &&
            observabilityColumns.rows[0]?.cnt === 5 &&
            observabilityIndexes.rows.length === 2;

        const foundColumns = columns.rows.map(r => r.column_name).sort().join(', ');
        console.log(`signature columns: ${foundColumns || 'MISSING'}`);
        console.log(`immutable audit trigger: ${trigger.rows.length ? 'OK' : 'MISSING'}`);
        console.log(`direct chat participant limit: ${chatTrigger.rows.length ? 'OK' : 'MISSING'}`);
        console.log(`notification realtime trigger: ${notificationTrigger.rows.length ? 'OK' : 'MISSING'}`);
        console.log(`device tokens table: ${deviceTokensTable.rows.length ? 'OK' : 'MISSING'}`);
        console.log(`template scope columns: ${templateScopesOk ? 'OK' : 'MISSING'}`);
        console.log(`task date/progress trigger: ${taskDateTrigger.rows.length ? 'OK' : 'MISSING'}`);
        console.log(`validation constraints: ${constraints.rows.length >= 3 ? 'OK' : 'MISSING'}`);
        console.log(`template create-all documents permission: ${createAllDocumentsPermission.rows.length >= 2 ? 'OK' : 'MISSING'}`);
        console.log(`template create-all tasks permission: ${createAllTasksPermission.rows.length >= 1 ? 'OK' : 'MISSING'}`);
        console.log(`clerk document registration permission: ${clerkRegistrationOk ? 'OK' : 'MISSING'}`);
        console.log(`bug reports and system logs: ${observabilityOk ? 'OK' : 'MISSING'}`);
        console.log(`unique lowercase username index: ${uniqueUsernameIndex.rows.length ? 'OK' : 'MISSING'}`);

        if (columns.rows.length !== 2 || trigger.rows.length === 0 || chatTrigger.rows.length === 0 ||
            notificationTrigger.rows.length === 0 || deviceTokensTable.rows.length === 0 ||
            !templateScopesOk || !createAllOk || taskDateTrigger.rows.length === 0 || constraints.rows.length < 3 ||
            !clerkRegistrationOk || !observabilityOk || uniqueUsernameIndex.rows.length === 0) {
            process.exitCode = 1;
        }
    } finally {
        await client.end();
    }
}

main().catch(error => {
    console.error('Verification error:', error.message);
    process.exitCode = 1;
});
