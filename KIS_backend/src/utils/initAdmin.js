const { query } = require('../config/database');
const bcrypt = require('bcryptjs');

// Параметры супер-админа. Пароль больше не хранится в коде — только в окружении.
const SUPER_ADMIN = {
    username: 'admin',
    email: 'admin@company.ru',
    telNum: '+79000000001',
    surname: 'Системный',
    name: 'Администратор',
    patronymic: '',
    roleId: 1
};

async function initSuperAdmin() {
    try {
        // Системный администратор всегда один. Флаг — единственный признак,
        // роль администратора (role_id = 1) могут иметь и обычные администраторы.
        const superAdmins = await query(
            `SELECT id, username, status, deleted_at FROM users
             WHERE is_super_admin = true
             ORDER BY (deleted_at IS NULL) DESC, id ASC`
        );

        if (superAdmins.rows.length > 0) {
            const primary = superAdmins.rows[0];

            // Гарантируем ровно один флаг системного администратора.
            if (superAdmins.rows.length > 1) {
                await query(
                    `UPDATE users SET is_super_admin = false
                     WHERE is_super_admin = true AND id <> $1`,
                    [primary.id]
                );
                console.log('🔧 Лишние флаги системного администратора сняты. Оставлен:', primary.username);
            }

            // Системный администратор неудаляем: если учётную запись
            // пометили удалённой или заблокировали в обход API — восстанавливаем.
            if (primary.deleted_at || primary.status !== 'active') {
                await query(
                    `UPDATE users SET deleted_at = NULL, status = 'active' WHERE id = $1`,
                    [primary.id]
                );
                console.log('🔧 Системный администратор восстановлен:', primary.username);
            }

            console.log('[OK] Системный администратор уже существует:', primary.username);
            return;
        }

        // Флага нет (например, БД обновлена со старой версии). Назначаем
        // существующую учётную запись admin, чтобы не дублировать логин.
        const legacyAdmin = await query(
            `SELECT id, username FROM users
             WHERE username = $1 AND deleted_at IS NULL
             LIMIT 1`,
            [SUPER_ADMIN.username]
        );

        if (legacyAdmin.rows.length > 0) {
            const legacyId = legacyAdmin.rows[0].id;
            await query(`UPDATE users SET is_super_admin = true WHERE id = $1`, [legacyId]);
            await query(
                `UPDATE users SET is_super_admin = false
                 WHERE is_super_admin = true AND id <> $1`,
                [legacyId]
            );
            console.log('[OK] Учётная запись назначена системным администратором:', legacyAdmin.rows[0].username);
            return;
        }

        const initialPassword = process.env.INITIAL_ADMIN_PASSWORD;
        if (!initialPassword || initialPassword.length < 12) {
            console.error('[ERROR] INITIAL_ADMIN_PASSWORD не задан или короче 12 символов. Системный админ не создан.');
            return;
        }

        console.log('🔧 Создание системного администратора...');

        const roleCheck = await query(`SELECT id FROM roles WHERE id = 1`);
        if (roleCheck.rows.length === 0) {
            await query(
                `INSERT INTO roles (id, name, permissions) VALUES (1, 'admin', '{"all": true}')`
            );
            console.log('   [OK] Роль admin создана');
        }

        let postId = null;
        const postCheck = await query(`SELECT id FROM posts WHERE name = 'Супер-администратор'`);
        if (postCheck.rows.length === 0) {
            const postResult = await query(
                `INSERT INTO posts (name) VALUES ('Супер-администратор') RETURNING id`
            );
            postId = postResult.rows[0].id;
            console.log('   [OK] Должность создана');
        } else {
            postId = postCheck.rows[0].id;
        }

        let deptId = null;
        const deptCheck = await query(`SELECT id FROM departments WHERE name = 'Администрирование'`);
        if (deptCheck.rows.length === 0) {
            const deptResult = await query(
                `INSERT INTO departments (name) VALUES ('Администрирование') RETURNING id`
            );
            deptId = deptResult.rows[0].id;
            console.log('   [OK] Подразделение создано');
        } else {
            deptId = deptCheck.rows[0].id;
        }

        const salt = await bcrypt.genSalt(12);
        const passwordHash = await bcrypt.hash(initialPassword, salt);

        const result = await query(
            `INSERT INTO users (username, surname, name, patronymic, email, tel_num, password_hash, role_id, post_id, department_id, status, is_super_admin)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'active', true)
             RETURNING id, username, email, role_id, is_super_admin`,
            [SUPER_ADMIN.username, SUPER_ADMIN.surname, SUPER_ADMIN.name, SUPER_ADMIN.patronymic,
             SUPER_ADMIN.email, SUPER_ADMIN.telNum, passwordHash, SUPER_ADMIN.roleId, postId, deptId]
        );

        console.log('[OK] Супер-администратор создан:', result.rows[0].username);
        console.log('   Пароль задан через INITIAL_ADMIN_PASSWORD. Смените его после первого входа.');

    } catch (error) {
        console.error('[ERROR] Ошибка создания супер-администратора:', error.message);
    }
}

module.exports = { initSuperAdmin };
