// Smoke-тест безопасности: требует запущенный сервер на http://localhost:3000
// и переменную INITIAL_ADMIN_PASSWORD в .env.
require('dotenv').config();
const WebSocket = require('ws');

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const password = process.env.INITIAL_ADMIN_PASSWORD;

function check(name, ok, detail = '') {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
    return ok;
}

async function json(path, { method = 'GET', token, body } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    let data = {};
    try { data = await res.json(); } catch (_) {}
    return { status: res.status, data };
}

function waitForMessage(ws, predicate, timeoutMs = 4000) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { cleanup(); reject(new Error('WS timeout')); }, timeoutMs);
        const handler = (raw) => {
            let msg;
            try { msg = JSON.parse(raw.toString()); } catch (_) { return; }
            if (predicate(msg)) { cleanup(); resolve(msg); }
        };
        const cleanup = () => { clearTimeout(timer); ws.off('message', handler); };
        ws.on('message', handler);
    });
}

function connectWs(token) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(BASE.replace(/^http/, 'ws'), ['bearer', token]);
        const timer = setTimeout(() => reject(new Error('WS connect timeout')), 4000);
        ws.on('open', () => { clearTimeout(timer); resolve(ws); });
        ws.on('error', (error) => { clearTimeout(timer); reject(error); });
    });
}

(async () => {
    let ok = true;

    const login = await json('/api/auth/login', {
        method: 'POST',
        body: { emailOrUsername: 'admin@company.ru', password }
    });
    ok &= check('admin login', login.status === 200, `status=${login.status}`);
    const token = login.data.token;
    if (!token) throw new Error('no token');

    const me = await json('/api/auth/me', { token });
    ok &= check('/auth/me with active session', me.status === 200, `status=${me.status}`);

    const roles = await json('/api/admin/roles', { token });
    ok &= check('admin can read roles', roles.status === 200, `status=${roles.status}`);

    const backups = await json('/api/admin/backup/list', { token });
    ok &= check('super admin can list backups', backups.status === 200, `status=${backups.status}`);

    // Отзыв сессии после logout
    const logout = await json('/api/auth/logout', { method: 'POST', token });
    ok &= check('logout', logout.status === 200, `status=${logout.status}`);
    const meAfterLogout = await json('/api/auth/me', { token });
    ok &= check('token rejected after logout', meAfterLogout.status === 401, `status=${meAfterLogout.status}`);

    const login2 = await json('/api/auth/login', {
        method: 'POST',
        body: { emailOrUsername: 'admin@company.ru', password }
    });
    const token2 = login2.data.token;
    ok &= check('re-login after logout', login2.status === 200, `status=${login2.status}`);
    if (!token2) throw new Error('no token2');

    // Валидация настроек
    const badSetting = await json('/api/admin/settings', {
        method: 'PUT', token: token2, body: { auto_archive_days: 0 }
    });
    ok &= check('invalid setting rejected', badSetting.status === 400, `status=${badSetting.status}`);

    const noToken = await json('/api/admin/roles');
    ok &= check('anonymous cannot read roles', noToken.status === 401, `status=${noToken.status}`);

    // Обычный пользователь и попытки эскалации
    const suffix = Date.now().toString().slice(-8);
    const userBody = {
        username: `sec_test_${suffix}`,
        surname: 'Тест',
        name: 'Безопасность',
        birthday: '1990-01-01',
        email: `sec_test_${suffix}@company.ru`,
        telNum: `+7900000${suffix}`,
        password: 'SecTest!' + suffix,
        roleId: 2
    };
    const created = await json('/api/admin/users', { method: 'POST', token: token2, body: userBody });
    ok &= check('create test user', created.status === 201, `status=${created.status}`);
    const testUserId = created.data.user?.id;

    if (testUserId) {
        const userLogin = await json('/api/auth/login', {
            method: 'POST',
            body: { emailOrUsername: userBody.email, password: userBody.password }
        });
        const userToken = userLogin.data.token;
        ok &= check('test user login', userLogin.status === 200, `status=${userLogin.status}`);

        if (userToken) {
            const escalate = await json('/api/admin/roles/2', {
                method: 'PUT',
                token: userToken,
                body: { permissions: { all: true, admin_panel: true } }
            });
            ok &= check('user cannot escalate via roles', escalate.status === 403, `status=${escalate.status}`);

            const userBackups = await json('/api/admin/backup/list', { token: userToken });
            ok &= check('user cannot list backups', userBackups.status === 403, `status=${userBackups.status}`);

            const ownPerms = await json('/api/admin/roles/2/permissions', { token: userToken });
            ok &= check('user can read own role permissions', ownPerms.status === 200, `status=${ownPerms.status}`);

            const otherPerms = await json('/api/admin/roles/1/permissions', { token: userToken });
            ok &= check('user cannot read other role permissions', otherPerms.status === 403, `status=${otherPerms.status}`);

            const media = await json('/api/chats/999999/media', { token: userToken });
            ok &= check('user cannot read foreign chat media', media.status === 403, `status=${media.status}`);

            const signatures = await json('/api/documents/999999/signatures', { token: userToken });
            ok &= check('user cannot read foreign document signatures', signatures.status === 403, `status=${signatures.status}`);

            const canSign = await json('/api/documents/999999/can-sign', { token: userToken });
            ok &= check('user cannot probe foreign document can-sign', canSign.status === 403, `status=${canSign.status}`);

            // Личный чат не должен превращаться в группу добавлением третьего участника
            const adminMe = await json('/api/auth/me', { token: token2 });
            const adminId = adminMe.data.user?.id;
            const contactRequest = await json(`/api/contacts/request/${testUserId}`, {
                method: 'POST', token: token2
            });
            const contactAccept = adminId
                ? await json(`/api/contacts/respond/${adminId}`, {
                    method: 'POST', token: userToken, body: { action: 'accept' }
                })
                : { status: 0 };
            ok &= check('direct chat contacts ready',
                contactRequest.status === 200 && contactAccept.status === 200,
                `request=${contactRequest.status}, accept=${contactAccept.status}`);

            const secondBody = {
                username: `sec_test2_${suffix}`,
                surname: 'Тест',
                name: 'Третий',
                birthday: '1991-01-01',
                email: `sec_test2_${suffix}@company.ru`,
                telNum: `+7900001${suffix}`,
                password: 'SecTest!' + suffix,
                roleId: 2
            };
            const secondCreated = await json('/api/admin/users', {
                method: 'POST', token: token2, body: secondBody
            });
            const secondUserId = secondCreated.data.user?.id;
            ok &= check('create third-party test user', secondCreated.status === 201 && !!secondUserId,
                `status=${secondCreated.status}`);

            const directChat = await json('/api/chats', {
                method: 'POST', token: token2, body: { userIds: [testUserId], isGroup: false }
            });
            const directChatId = directChat.data.chatId;
            ok &= check('create direct chat', directChat.status === 201 && !!directChatId,
                `status=${directChat.status}`);

            if (directChatId && secondUserId) {
                const addThird = await json(`/api/chats/${directChatId}/participants`, {
                    method: 'POST', token: token2, body: { userIds: [secondUserId] }
                });
                ok &= check('cannot add third participant to direct chat', addThird.status === 403,
                    `status=${addThird.status}`);

                const settings = await json(`/api/chats/${directChatId}/settings`, { token: token2 });
                const participantCount = settings.data.participants?.length;
                ok &= check('direct chat still has two participants',
                    settings.status === 200 && participantCount === 2, `count=${participantCount}`);

                // Мобильная связка: токен устройства, настройки уведомлений, REST -> WS и офлайн-уведомление.
                const fakeFcmToken = `fcm_test_${suffix}_${'a'.repeat(40)}`;
                const registerDevice = await json('/api/notifications/device-tokens', {
                    method: 'POST', token: userToken,
                    body: { token: fakeFcmToken, platform: 'android', appVersion: '1.0' }
                });
                ok &= check('device token registered', registerDevice.status === 200,
                    `status=${registerDevice.status}`);

                const devices = await json('/api/notifications/device-tokens', { token: userToken });
                const masked = devices.data.devices?.find(d => d.tokenMasked?.startsWith('fcm_test'));
                ok &= check('device token list masks secret',
                    devices.status === 200 && !!masked && !JSON.stringify(devices.data).includes(fakeFcmToken),
                    `status=${devices.status}`);

                const prefSave = await json('/api/users/notification-settings', {
                    method: 'PUT', token: userToken, body: { settings: { internal_notifications: true } }
                });
                const prefBad = await json('/api/users/notification-settings', {
                    method: 'PUT', token: userToken, body: { settings: { unknown_key: true } }
                });
                ok &= check('notification settings validated',
                    prefSave.status === 200 && prefBad.status === 400,
                    `save=${prefSave.status}, bad=${prefBad.status}`);

                try {
                    const ws = await connectWs(userToken);
                    const text1 = `mobile-online-${suffix}`;
                    const deliveryPromise = waitForMessage(
                        ws,
                        m => m.type === 'new-message' && m.message?.content === text1
                    );
                    const sent1 = await json(`/api/chats/${directChatId}/messages`, {
                        method: 'POST', token: token2, body: { content: text1 }
                    });
                    const delivered = await deliveryPromise;
                    ok &= check('REST message delivered over WS',
                        sent1.status === 201 && !!delivered, `status=${sent1.status}`);
                    ws.close(1000, 'test done');

                    const text2 = `mobile-offline-${suffix}`;
                    const sent2 = await json(`/api/chats/${directChatId}/messages`, {
                        method: 'POST', token: token2, body: { content: text2 }
                    });
                    let offlineNote = null;
                    for (let attempt = 0; attempt < 12 && !offlineNote; attempt += 1) {
                        const list = await json('/api/notifications', { token: userToken });
                        offlineNote = list.data.notifications?.find(n =>
                            n.category === 'message' &&
                            Number(n.link_id) === Number(directChatId) &&
                            String(n.content).includes(text2)
                        );
                        if (!offlineNote) await new Promise(resolve => setTimeout(resolve, 200));
                    }
                    ok &= check('offline chat notification created',
                        sent2.status === 201 && !!offlineNote, `status=${sent2.status}`);
                } catch (error) {
                    ok &= check('mobile realtime delivery', false, error.message);
                }

                await json(`/api/chats/${directChatId}`, { method: 'DELETE', token: token2 });
            }
            if (secondUserId) {
                await json(`/api/admin/users/${secondUserId}`, { method: 'DELETE', token: token2 });
            }

            await new Promise((resolve) => {
                const ws = new WebSocket('ws://localhost:3000', ['bearer', userToken]);
                const timer = setTimeout(() => { try { ws.close(); } catch (_) {} resolve(); }, 3000);
                ws.on('open', () => ws.send(JSON.stringify({
                    type: 'send-message', chatId: 999999, content: 'should be rejected'
                })));
                ws.on('message', (raw) => {
                    const msg = JSON.parse(raw.toString());
                    if (msg.type === 'error' && /Нет доступа к чату/.test(msg.message || '')) {
                        ok &= check('WS rejects foreign chat', true);
                    } else if (msg.type === 'connection-confirmed') {
                        // ждём ошибку
                    }
                });
                ws.on('close', () => { clearTimeout(timer); resolve(); });
                ws.on('error', () => { clearTimeout(timer); try { ws.close(); } catch (_) {} resolve(); });
            });
        }

        const removed = await json(`/api/admin/users/${testUserId}`, { method: 'DELETE', token: token2 });
        ok &= check('cleanup test user', removed.status === 200, `status=${removed.status}`);
    }

    console.log(ok ? '\nALL CHECKS PASSED' : '\nSOME CHECKS FAILED');
    process.exit(ok ? 0 : 1);
})().catch(e => {
    console.error('SMOKE ERROR:', e.message);
    process.exit(1);
});
