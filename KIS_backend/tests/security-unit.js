// Юнит-тесты утилит безопасности. Не требуют БД и запущенного сервера.
// Использование: npm run test:unit
require('dotenv').config();

// Тестовый секрет: никогда не используем боевой SIGNING_SECRET из .env.
process.env.SIGNING_SECRET = 'unit-test-signing-secret-only';

const assert = require('assert');
const { signDocument, verifyDocumentSignature, buildSignaturePayload } = require('../src/utils/signature');
const { canTransition, assertTransition, ALL_STATUSES } = require('../src/utils/documentStateMachine');
const { resolvePublicUri } = require('../src/utils/safePaths');
const { sanitizeDocValues, sanitizeTemplateData, sanitizeHtmlBasic } = require('../src/utils/inputSafety');
const {
    validateSettingValue,
    SettingsValidationError
} = require('../src/utils/systemSettings');

let passed = 0;
function test(name, fn) {
    try {
        fn();
        passed++;
        console.log(`PASS ${name}`);
    } catch (error) {
        console.error(`FAIL ${name} :: ${error.message}`);
        process.exitCode = 1;
    }
}

// ---------- ЭЦП ----------
test('signature payload includes all bound fields', () => {
    const payload = buildSignaturePayload({
        documentId: 7, versionId: 3, userId: 12, fileHash: 'abc', signedAt: '2026-01-01T00:00:00.000Z'
    });
    assert.strictEqual(payload, '7|3|12|abc|2026-01-01T00:00:00.000Z');
});

test('signature round-trip is valid', () => {
    const input = {
        documentId: 7, versionId: 3, userId: 12, fileHash: 'abc', signedAt: '2026-01-01T00:00:00.000Z'
    };
    const sig = signDocument(input);
    assert.strictEqual(typeof sig.payload_hash, 'string');
    assert.strictEqual(typeof sig.signature_value, 'string');
    assert.strictEqual(verifyDocumentSignature(sig), true);
});

test('signature rejects tampered payload hash', () => {
    const sig = signDocument({ documentId: 7, userId: 12, fileHash: 'abc', signedAt: 'x' });
    const forged = { ...sig, payload_hash: sig.payload_hash.slice(0, -1) + (sig.payload_hash.endsWith('0') ? '1' : '0') };
    assert.strictEqual(verifyDocumentSignature(forged), false);
});

test('signature rejects forged signature value', () => {
    const sig = signDocument({ documentId: 7, userId: 12, fileHash: 'abc', signedAt: 'x' });
    const forged = { ...sig, signature_value: '0'.repeat(64) };
    assert.strictEqual(verifyDocumentSignature(forged), false);
});

test('missing signature data yields null', () => {
    assert.strictEqual(verifyDocumentSignature(null), null);
    assert.strictEqual(verifyDocumentSignature({ payload_hash: 'a' }), null);
});

// ---------- Конечный автомат статусов ----------
test('allowed status transitions', () => {
    assert.strictEqual(canTransition('draft', 'on_approval'), true);
    assert.strictEqual(canTransition('on_approval', 'signed'), true);
    assert.strictEqual(canTransition('approved', 'registered'), true);
    assert.strictEqual(canTransition('registered', 'archived'), true);
    assert.strictEqual(canTransition('cancelled', 'draft'), true);
});

test('forbidden status transitions', () => {
    assert.strictEqual(canTransition('draft', 'registered'), false);
    assert.strictEqual(canTransition('archived', 'draft'), false);
    assert.strictEqual(canTransition('registered', 'on_approval'), false);
    assert.strictEqual(canTransition('unknown', 'draft'), false);
    assert.strictEqual(canTransition('on_approval', 'unknown'), false);
    assert.throws(() => assertTransition('archived', 'draft'), /Недопустимый переход/);
    assert.strictEqual(assertTransition('draft', 'draft'), undefined);
    assert.strictEqual(ALL_STATUSES.includes('revision'), true);
});

// ---------- Безопасные пути ----------
test('safe path resolves valid relative URI', () => {
    const base = __dirname;
    const resolved = resolvePublicUri(base, '/uploads/file.pdf');
    assert.strictEqual(resolved, require('path').join(base, 'uploads/file.pdf'));
});

test('safe path blocks traversal and absolute paths', () => {
    for (const uri of ['/../secret', '/uploads/../../secret', '/..%2Fsecret', '/C:/Windows/system.ini', 'uploads/file']) {
        assert.throws(() => resolvePublicUri(__dirname, uri), /Недопустимый путь/, uri);
    }
});

// ---------- Санитизация входных данных ----------
test('dangerous prototype keys are removed', () => {
    const input = JSON.parse('{"__proto__":{"polluted":true},"safe":"ok","constructor":"bad"}');
    const result = sanitizeDocValues(input);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(result, '__proto__'), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(result, 'constructor'), false);
    assert.strictEqual(result.safe, 'ok');
    assert.strictEqual({}.polluted, undefined);
});

test('template data is normalized', () => {
    const result = sanitizeTemplateData({
        fields: [{ key: 'f1', label: 'Поле', type: 'text', options: ['a', 'b'] }, { label: 'без ключа' }],
        placeholders: null,
        settings: [],
        detectedPlaceholders: 'nope'
    });
    assert.strictEqual(result.fields.length, 1);
    assert.deepStrictEqual(result.placeholders, {});
    assert.deepStrictEqual(result.settings, {});
    assert.deepStrictEqual(result.detectedPlaceholders, []);
});

test('HTML sanitizer removes scripts, handlers and javascript urls', () => {
    const dirty = '<p onclick="alert(1)">Текст</p><script>alert(2)</script><a href="javascript:alert(3)">x</a>';
    const clean = sanitizeHtmlBasic(dirty);
    assert.strictEqual(/<script/i.test(clean), false);
    assert.strictEqual(/onclick/i.test(clean), false);
    assert.strictEqual(/javascript:/i.test(clean), false);
    assert.match(clean, /Текст/);
});

// ---------- Валидация настроек ----------
test('settings reject unknown keys', () => {
    assert.throws(() => validateSettingValue('drop_database', true), SettingsValidationError);
});

test('settings validate booleans, numbers and enums', () => {
    assert.strictEqual(validateSettingValue('enable_2fa', 'true'), true);
    assert.strictEqual(validateSettingValue('enable_2fa', 0), false);
    assert.strictEqual(validateSettingValue('auto_archive_days', '90'), 90);
    assert.throws(() => validateSettingValue('auto_archive_days', 0), SettingsValidationError);
    assert.throws(() => validateSettingValue('auto_archive_days', 1.5), SettingsValidationError);
    assert.strictEqual(validateSettingValue('backup_schedule', 'weekly'), 'weekly');
    assert.throws(() => validateSettingValue('backup_schedule', 'always'), SettingsValidationError);
});

test('settings validate emails, time and paths', () => {
    assert.strictEqual(validateSettingValue('notify_email', 'admin@company.ru'), 'admin@company.ru');
    assert.throws(() => validateSettingValue('notify_email', 'not-an-email'), SettingsValidationError);
    assert.strictEqual(validateSettingValue('backup_time', '02:00'), '02:00');
    assert.throws(() => validateSettingValue('backup_time', '25:00'), SettingsValidationError);
    assert.strictEqual(validateSettingValue('storage_path', './uploads'), './uploads');
    assert.throws(() => validateSettingValue('storage_path', '../../etc'), SettingsValidationError);
});

test('settings validate file type list', () => {
    assert.deepStrictEqual(validateSettingValue('allowed_file_types', ['.PDF', 'docx']), ['pdf', 'docx']);
    assert.throws(() => validateSettingValue('allowed_file_types', ['doc;rm']), SettingsValidationError);
    assert.throws(() => validateSettingValue('allowed_file_types', 'not-json'), SettingsValidationError);
});

console.log(`\n${passed} unit checks passed.`);
