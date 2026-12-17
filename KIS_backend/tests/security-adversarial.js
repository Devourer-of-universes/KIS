// Контролируемые проверки на проникновение против ЛОКАЛЬНОГО запущенного сервера.
// Ничего не удаляет и не меняет в БД; все нагрузочные тесты ограничены.
// usage: node tests/security-adversarial.js
require('dotenv').config();

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const results = [];
let ok = true;

function check(name, passed, detail = '') {
    results.push({ name, passed, detail });
    if (!passed) ok = false;
    console.log(`${passed ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

async function request(path, options = {}) {
    const { method = 'GET', token, body, headers = {}, rawBody } = options;
    const allHeaders = { ...headers };
    if (token) allHeaders.Authorization = `Bearer ${token}`;
    if (body !== undefined || rawBody !== undefined) allHeaders['Content-Type'] = 'application/json';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
        const res = await fetch(BASE + path, {
            method,
            headers: allHeaders,
            body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
            signal: controller.signal
        });
        const text = await res.text();
        let data = null;
        try { data = JSON.parse(text); } catch (_) {}
        return { status: res.status, text, data, headers: res.headers };
    } finally {
        clearTimeout(timer);
    }
}

async function health(label) {
    const res = await request('/api/auth/me');
    check(label, res.status === 401 || res.status === 429, `status=${res.status}`);
}

(async () => {
    await health('server alive (baseline)');

    // 1. CORS: чужой Origin не должен получать разрешение
    const cors = await request('/api/auth/me', { headers: { Origin: 'https://evil.example' } });
    check('CORS rejects foreign origin',
        !cors.headers.get('access-control-allow-origin'),
        `status=${cors.status}`);

    // 2. SQL-инъекция в логине
    const sqliLogin = await request('/api/auth/login', {
        method: 'POST',
        body: { emailOrUsername: "' OR 1=1--", password: "' OR 1=1--" }
    });
    check('SQLi in login rejected', sqliLogin.status === 401, `status=${sqliLogin.status}`);

    // 3. Получаем валидный токен администратора (не выводим его)
    const adminLogin = await request('/api/auth/login', {
        method: 'POST',
        body: { emailOrUsername: 'admin@company.ru', password: process.env.INITIAL_ADMIN_PASSWORD }
    });
    const token = adminLogin.data?.token;
    check('admin login for tests', adminLogin.status === 200 && !!token, `status=${adminLogin.status}`);
    if (!token) throw new Error('cannot continue without admin token');

    // 4. SQL-инъекция в фильтре статусов
    const sqliFilter = await request('/api/documents?status=' + encodeURIComponent("' OR 1=1--"), { token });
    check('SQLi in status filter harmless',
        sqliFilter.status === 200 && Array.isArray(sqliFilter.data?.documents),
        `status=${sqliFilter.status}`);

    // 5. Path traversal в статике и загрузках
    const traversalPaths = [
        '/uploads/..%2fpackage.json',
        '/uploads/%2e%2e%2fpackage.json',
        '/uploads/..%5cpackage.json'
    ];
    let traversalOk = true;
    for (const p of traversalPaths) {
        const res = await request(p);
        if (res.status === 200 && res.text.includes('kis_backend')) traversalOk = false;
    }
    check('path traversal blocked', traversalOk);

    // 6. Подмена JWT: alg=none, слабый секрет, чужой user id без сессии
    const base64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const forgedNone = `${base64url({ alg: 'none', typ: 'JWT' })}.${base64url({ id: 12 })}.`;
    const jwt = require('jsonwebtoken');
    const forgedWeak = jwt.sign({ id: 12 }, 'secretkey', { algorithm: 'HS256' });
    for (const [name, forged] of [['alg=none', forgedNone], ['legacy weak secret', forgedWeak]]) {
        const res = await request('/api/admin/roles', { token: forged });
        check(`forged JWT rejected (${name})`, res.status === 401, `status=${res.status}`);
    }

    // 7. Слишком большой JSON
    const big = await request('/api/auth/login', {
        method: 'POST',
        rawBody: JSON.stringify({ emailOrUsername: 'x'.repeat(3 * 1024 * 1024), password: 'y' })
    });
    check('oversized body rejected', big.status === 413, `status=${big.status}`);
    await health('server alive after oversized body');

    // 8. XSS-строка в данных не должна исполняться в ответе API (проверка санитизации на клиенте ниже)
    const xss = '<img src=x onerror=alert(1)>';
    const xssEcho = await request('/api/documents?search=' + encodeURIComponent(xss), { token });
    check('XSS in search does not break API', xssEcho.status === 200, `status=${xssEcho.status}`);

    // 9. Брютфорс с подменой X-Forwarded-For (проверка обхода rate-limit)
    let locked = false;
    for (let i = 0; i < 14; i++) {
        const res = await request('/api/auth/login', {
            method: 'POST',
            headers: { 'X-Forwarded-For': `198.51.100.${i + 1}` },
            body: { emailOrUsername: 'no_such_user', password: 'wrong' }
        });
        if (res.status === 429) locked = true;
    }
    check('login brute-force blocked', locked, locked ? 'rate limit triggered' : 'RATE LIMIT BYPASS VIA X-Forwarded-For');

    // 10. Мини-DDoS: 60 параллельных запросов с одним IP, лимит должен сработать
    const burst = await Promise.all(Array.from({ length: 340 }, () =>
        request('/api/auth/me', { headers: { 'X-Forwarded-For': '203.0.113.99' } })
    ));
    const throttled = burst.filter(r => r.status === 429).length;
    check('burst traffic throttled', throttled > 0, `429 responses: ${throttled}/${burst.length}`);
    await health('server alive after burst');

    console.log(`\n${results.filter(r => r.passed).length}/${results.length} adversarial checks passed.`);
    process.exit(ok ? 0 : 1);
})().catch(error => {
    console.error('ADVERSARIAL ERROR:', error.message);
    process.exit(1);
});
