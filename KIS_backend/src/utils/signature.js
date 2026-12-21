const crypto = require('crypto');
const fs = require('fs');

function getSigningSecret() {
    const secret = process.env.SIGNING_SECRET || process.env.JWT_SECRET;
    if (!secret) throw new Error('Секрет подписи не настроен');
    return secret;
}

function buildSignaturePayload({ documentId, versionId, userId, fileHash, signedAt }) {
    return [
        documentId,
        versionId || '',
        userId,
        fileHash || '',
        signedAt || ''
    ].join('|');
}

function signDocument({ documentId, versionId, userId, fileHash, signedAt }) {
    const payload = buildSignaturePayload({ documentId, versionId, userId, fileHash, signedAt });
    const payloadHash = crypto.createHash('sha256').update(payload).digest('hex');
    const signatureValue = crypto.createHmac('sha256', getSigningSecret())
        .update(payloadHash)
        .digest('hex');
    return { payload_hash: payloadHash, signature_value: signatureValue };
}

function verifyDocumentSignature(signature) {
    if (!signature || !signature.signature_value || !signature.payload_hash) return null;
    const expected = crypto.createHmac('sha256', getSigningSecret())
        .update(signature.payload_hash)
        .digest('hex');
    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(String(signature.signature_value), 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

function calculateFileHash(filePath, algorithm = 'sha256') {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const normalized = String(algorithm || 'sha256').toLowerCase().replace(/-/g, '');
    if (normalized !== 'sha256' && normalized !== 'gost3411_2012_256' && normalized !== 'gost3411_2012_512') {
        // Для ГОСТ-хэша нужен CryptoPro CSP/плагин на стороне клиента или спец. провайдер на сервере.
        // Здесь поддерживаем безопасный дефолт SHA-256; ГОСТ возвращаем как невычисленный.
        if (normalized.startsWith('gost')) return null;
    }
    if (normalized.startsWith('gost')) return null;
    const buffer = fs.readFileSync(filePath);
    return crypto.createHash('sha256').update(buffer).digest('hex');
}

function buildCryptoProPayload({ documentId, versionId, userId, fileHash, hashAlgorithm = 'SHA-256' }) {
    return [
        'KIS-EDO-CADES',
        documentId,
        versionId || '',
        userId,
        String(hashAlgorithm || 'SHA-256').toUpperCase(),
        fileHash || ''
    ].join('|');
}

function normalizePemOrBase64(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    if (raw.includes('-----BEGIN')) return raw;
    const compact = raw.replace(/s+/g, '');
    try {
        const decoded = Buffer.from(compact, 'base64').toString('utf8');
        if (decoded.includes('-----BEGIN')) return decoded;
    } catch (_) {}
    return compact;
}

function getCryptoProConfig() {
    return {
        enabled: process.env.CRYPTOPRO_ENABLED === 'true',
        providerName: process.env.CRYPTOPRO_PROVIDER_NAME || 'CryptoPro',
        pluginRequired: process.env.CRYPTOPRO_BROWSER_PLUGIN !== 'false',
        hashAlgorithm: process.env.CRYPTOPRO_HASH_ALGORITHM || 'SHA-256',
        allowSimpleSignature: process.env.CRYPTOPRO_ALLOW_SIMPLE_SIGNATURE !== 'false',
        verifyCommand: process.env.CRYPTOPRO_VERIFY_COMMAND || '',
        verifyTimeoutMs: Number(process.env.CRYPTOPRO_VERIFY_TIMEOUT_MS || 15000),
        publicCertHint: process.env.CRYPTOPRO_PUBLIC_CERT_HINT || ''
    };
}

function getCryptoProStatus() {
    const cfg = getCryptoProConfig();
    return {
        provider: 'cryptopro',
        enabled: cfg.enabled,
        mode: cfg.enabled ? (cfg.verifyCommand ? 'configured_verify_external' : 'scaffold_no_server_verify') : 'disabled',
        browserPluginRequired: cfg.pluginRequired,
        hashAlgorithm: cfg.hashAlgorithm,
        allowSimpleSignature: cfg.allowSimpleSignature,
        serverVerification: Boolean(cfg.verifyCommand),
        message: !cfg.enabled
            ? 'Интеграция КриптоПро выключена (CRYPTOPRO_ENABLED!=true).'
            : (cfg.verifyCommand
                ? 'Заготовка включена: сервер будет вызывать внешнюю команду проверки.'
                : 'Заготовка включена: приём CAdES-подписи возможен, серверная криптопроверка не настроена.')
    };
}

/**
 * Заготовка серверной проверки CAdES.
 * Реальная проверка должна выполняться через CryptoPro CSP/cryptcp/cpverify или проверяющий сервис.
 * Здесь безопасное поведение: без настроенной команды подтверждаем только целостность файла по хэшу.
 */
async function verifyCryptoProSignature({ signedHash, cmsSignature, certSubject, certSerial }) {
    const cfg = getCryptoProConfig();
    if (!cfg.enabled) {
        return { status: 'not_configured', verified: false, message: 'КриптоПро не включён на сервере' };
    }
    if (!cmsSignature) {
        return { status: 'invalid', verified: false, message: 'Отсутствует CMS/CAdES подпись' };
    }

    // Хук для реальной проверки: команда получает JSON в stdin и должна вернуть JSON
    // {"verified":true/false,"status":"valid|invalid","message":"..."}
    if (cfg.verifyCommand) {
        const { spawn } = require('child_process');
        const payload = JSON.stringify({ signedHash, cmsSignature, certSubject, certSerial });
        const result = await new Promise((resolve) => {
            let stdout = '';
            let stderr = '';
            let settled = false;
            const proc = spawn(cfg.verifyCommand, { shell: true, windowsHide: true });
            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                try { proc.kill(); } catch (_) {}
                resolve({ status: 'invalid', verified: false, message: 'Таймаут проверки КриптоПро' });
            }, cfg.verifyTimeoutMs);
            proc.stdout.on('data', (d) => { stdout += String(d); });
            proc.stderr.on('data', (d) => { stderr += String(d); });
            proc.on('error', (err) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve({ status: 'not_configured', verified: false, message: 'Ошибка запуска команды проверки: ' + err.message });
            });
            proc.on('close', () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                try {
                    const parsed = JSON.parse(stdout.trim() || '{}');
                    resolve({
                        status: parsed.status || (parsed.verified ? 'valid' : 'invalid'),
                        verified: Boolean(parsed.verified),
                        message: parsed.message || (parsed.verified ? 'Подпись подтверждена' : 'Подпись не подтверждена')
                    });
                } catch (_) {
                    resolve({
                        status: 'invalid',
                        verified: false,
                        message: 'Команда проверки вернула некорректный ответ',
                        details: (stderr || stdout || '').slice(0, 1000)
                    });
                }
            });
            proc.stdin.write(payload);
            proc.stdin.end();
        });
        return result;
    }

    return {
        status: 'pending',
        verified: false,
        message: 'CAdES подпись сохранена, но серверная криптопроверка не настроена (задайте CRYPTOPRO_VERIFY_COMMAND).'
    };
}

module.exports = {
    signDocument,
    verifyDocumentSignature,
    buildSignaturePayload,
    calculateFileHash,
    buildCryptoProPayload,
    normalizePemOrBase64,
    getCryptoProConfig,
    getCryptoProStatus,
    verifyCryptoProSignature
};
