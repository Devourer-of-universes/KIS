const { query } = require('../config/database');

// Системный администратор (users.is_super_admin) по требованиям виден
// только самому себе. Обычные администраторы (role_id = 1 без флага)
// подчиняются общим правилам видимости.
function isSuperAdminRequester(req) {
    return req?.user?.is_super_admin === true;
}

// SQL-условие для запросов с алиасом таблицы users (по умолчанию u):
// скрывает системного администратора от всех, кроме него самого.
function hideSuperAdminSql(alias, req) {
    if (isSuperAdminRequester(req)) return '';
    const safeAlias = String(alias || 'u').replace(/[^a-zA-Z0-9_]/g, '') || 'u';
    return ` AND ${safeAlias}.is_super_admin = false`;
}

// Проверка, является ли указанный пользователь системным администратором.
async function isSuperAdminId(userId) {
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) return false;
    const result = await query(
        `SELECT 1 FROM users
         WHERE id = $1 AND is_super_admin = true AND deleted_at IS NULL`,
        [id]
    );
    return result.rows.length > 0;
}

module.exports = {
    isSuperAdminRequester,
    hideSuperAdminSql,
    isSuperAdminId
};
