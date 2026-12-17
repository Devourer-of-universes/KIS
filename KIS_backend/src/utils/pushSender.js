const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { query } = require('../config/database');

const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

let cachedServiceAccount = null;
let cachedAccessToken = null;
let cachedAccessTokenExpiresAt = 0;

function getServiceAccount() {
    if (cachedServiceAccount) return cachedServiceAccount;

    const inline = process.env.FCM_SERVICE_ACCOUNT_JSON;
    const filePath = process.env.FCM_SERVICE_ACCOUNT_PATH;
    let raw = null;

    if (inline && inline.trim().startsWith('{')) {
        raw = inline;
    } else if (filePath) {
        const resolved = path.isAbsolute(filePath)
            ? filePath
            : path.resolve(process.cwd(), filePath);
        raw = fs.readFileSync(resolved, 'utf8');
    }

    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed.client_email || !parsed.private_key || !parsed.project_id) {
        throw new Error('Некорректные данные service account для FCM');
    }
    cachedServiceAccount = parsed;
    return cachedServiceAccount;
}

function base64Url(value) {
    return Buffer.from(value)
        .toString('base64')
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');
}

function getGoogleAccessToken(serviceAccount) {
    const now = Math.floor(Date.now() / 1000);
    if (cachedAccessToken && cachedAccessTokenExpiresAt > now + 60) {
        return Promise.resolve(cachedAccessToken);
    }

    const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const payload = base64Url(JSON.stringify({
        iss: serviceAccount.client_email,
        scope: SCOPE,
        aud: TOKEN_URL,
        iat: now,
        exp: now + 3600
    }));
    const unsigned = `${header}.${payload}`;
    const signature = crypto
        .sign('RSA-SHA256', Buffer.from(unsigned), serviceAccount.private_key)
        .toString('base64')
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');
    const assertion = `${unsigned}.${signature}`;

    const body = new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion
    });

    return fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body
    }).then(async (response) => {
        if (!response.ok) throw new Error(`OAuth token HTTP ${response.status}`);
        const data = await response.json();
        cachedAccessToken = data.access_token;
        cachedAccessTokenExpiresAt = now + Number(data.expires_in || 3600);
        return cachedAccessToken;
    });
}

async function getUserPushSettings(userId, category, linkType, linkId) {
    const settingsResult = await query(
        `SELECT setting_key, setting_value FROM notification_settings
         WHERE user_id = $1 AND setting_key IN ('internal_notifications', 'email_notifications')`,
        [userId]
    );
    const settings = {};
    for (const row of settingsResult.rows) settings[row.setting_key] = row.setting_value;
    if (String(settings.internal_notifications).toLowerCase() === 'false') return false;

    if (category === 'message' && linkType === 'chat' && linkId) {
        const muted = await query(
            `SELECT 1 FROM chat_participants
             WHERE chat_id = $1 AND user_id = $2 AND is_muted = true`,
            [linkId, userId]
        );
        if (muted.rows.length) return false;
    }
    return true;
}

async function sendToOne(accessToken, projectId, token, notification) {
    const url = `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;
    const response = await fetch(url, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            message: {
                token,
                notification: {
                    title: String(notification.title || 'Уведомление').slice(0, 150),
                    body: String(notification.content || '').slice(0, 400)
                },
                data: {
                    notificationId: String(notification.id || ''),
                    category: String(notification.category || 'system'),
                    linkType: String(notification.link_type || ''),
                    linkId: String(notification.link_id || ''),
                    chatId: String(notification.link_type === 'chat' ? (notification.link_id || '') : '')
                },
                android: {
                    priority: notification.priority === 'high' ? 'HIGH' : 'NORMAL',
                    notification: {
                        channelId: 'kis_notifications',
                        defaultSound: true,
                        visibility: 'PUBLIC'
                    }
                }
            }
        })
    });
    if (!response.ok) {
        const status = response.status;
        if (status === 404 || status === 400) return { token, invalid: true };
        throw new Error(`FCM HTTP ${status}`);
    }
    return { token, invalid: false };
}

async function sendPushToUser(userId, notification) {
    try {
        const serviceAccount = getServiceAccount();
        if (!serviceAccount) return;

        const allowed = await getUserPushSettings(
            userId,
            notification.category,
            notification.link_type,
            notification.link_id
        );
        if (!allowed) return;

        const tokensResult = await query(
            `SELECT token FROM device_tokens
             WHERE user_id = $1 AND is_active = true`,
            [userId]
        );
        if (!tokensResult.rows.length) return;

        const accessToken = await getGoogleAccessToken(serviceAccount);
        const invalidTokens = [];
        for (const row of tokensResult.rows) {
            try {
                const result = await sendToOne(accessToken, serviceAccount.project_id, row.token, notification);
                if (result.invalid) invalidTokens.push(row.token);
            } catch (error) {
                console.error('FCM send error:', error.message);
            }
        }

        if (invalidTokens.length) {
            await query(
                `UPDATE device_tokens SET is_active = false, updated_at = CURRENT_TIMESTAMP
                 WHERE user_id = $1 AND token = ANY($2::text[])`,
                [userId, invalidTokens]
            );
        }
    } catch (error) {
        // Не раскрываем детали конфигурации/секретов в логах.
        console.error('Push delivery skipped:', error.message);
    }
}

module.exports = { sendPushToUser };
