const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { authMiddleware } = require('../middleware/auth');
const { query, transaction } = require('../config/database');
const { requireDocumentAccess } = require('../utils/documentAccess');
const {
    signDocument,
    verifyDocumentSignature,
    buildSignaturePayload,
    calculateFileHash,
    buildCryptoProPayload,
    getCryptoProStatus,
    verifyCryptoProSignature
} = require('../utils/signature');
const { resolvePublicUri } = require('../utils/safePaths');
const { assertTransition } = require('../utils/documentStateMachine');

// =====================================================
// ПОДПИСИ ДОКУМЕНТОВ
// Простая подпись (внутренняя) + заготовка под КриптоПро (CAdES)
// =====================================================

function getVersionFileInfo(versionRow) {
    if (!versionRow?.file_uri) return { fileHash: null, filePath: null };
    const filePath = resolvePublicUri(path.join(__dirname, '../../public'), versionRow.file_uri);
    const fileHash = calculateFileHash(filePath, 'sha256');
    return { fileHash, filePath };
}

function pickSignatureColumns(row) {
    // Совместимость со старыми строками (до миграции 014)
    return {
        signature_provider: row.signature_provider || (row.signature_type === 'simple' ? 'internal' : 'internal'),
        signature_format: row.signature_format || (row.signature_type === 'simple' ? 'simple_hmac' : null),
        hash_algorithm: row.hash_algorithm || 'SHA-256',
        verification_status: row.verification_status || (row.signature_value ? 'not_checked' : 'not_checked')
    };
}

async function canSign(documentId, userId, isSuperAdmin = false) {
    const docResult = await query(
        `SELECT * FROM documents WHERE id = $1 AND deleted_at IS NULL`,
        [documentId]
    );

    if (docResult.rows.length === 0) {
        return { allowed: false, reason: 'Документ не найден' };
    }

    const doc = docResult.rows[0];

    if (doc.status !== 'on_approval') {
        return {
            allowed: false,
            reason: `Подписание доступно только в статусе "На согласовании". Текущий статус: ${doc.status}`
        };
    }

    const routeResult = await query(
        `SELECT * FROM document_routes WHERE document_id = $1 ORDER BY id DESC LIMIT 1`,
        [documentId]
    );

    if (routeResult.rows.length === 0) {
        return { allowed: false, reason: 'Маршрут не найден' };
    }

    const steps = routeResult.rows[0].route_data?.steps || [];
    const currentStep = steps.find(s => s.status === 'pending');

    if (!currentStep) {
        return { allowed: false, reason: 'Нет активных шагов' };
    }

    if (currentStep.type !== 'signature') {
        return {
            allowed: false,
            reason: 'Текущий этап не является этапом подписания',
            current_step: currentStep
        };
    }

    if (currentStep.user_id !== userId && !isSuperAdmin) {
        return {
            allowed: false,
            reason: 'Вы не назначены на этот этап',
            current_step: currentStep
        };
    }

    return { allowed: true, currentStep, document: doc };
}

async function getLatestVersion(clientOrQuery, documentId) {
    const runner = clientOrQuery.query ? clientOrQuery : { query };
    const result = await runner.query(
        `SELECT id, version_number, file_uri, file_name
         FROM document_versions
         WHERE document_id = $1
         ORDER BY version_number DESC LIMIT 1`,
        [documentId]
    );
    return result.rows[0] || null;
}

async function notifyAfterSign(result, documentId) {
    if (result.isFinished) {
        await query(
            `INSERT INTO notifications (user_id, category, priority, title, content, link_type, link_id)
             VALUES ($1, 'document', 'normal', $2, $3, 'document', $4)`,
            [
                result.document.created_by,
                'Документ подписан',
                `Документ "${result.document.title}" подписан всеми участниками`,
                documentId
            ]
        );
    } else if (result.nextStep) {
        await query(
            `INSERT INTO notifications (user_id, category, priority, title, content, link_type, link_id)
             VALUES ($1, 'document', 'normal', $2, $3, 'document', $4)`,
            [
                result.nextStep.user_id,
                `Документ "${result.document.title}" ждёт вашего действия`,
                `Этап: ${result.nextStep.role || result.nextStep.type}`,
                documentId
            ]
        );
    }
}

// =====================================================
// СТАТУС ПРОВАЙДЕРА ЭЦП (заготовка КриптоПро)
// =====================================================
router.get('/signature-provider/status', authMiddleware, async (req, res) => {
    res.json(getCryptoProStatus());
});

// =====================================================
// ПОДГОТОВКА ДАННЫХ ДЛЯ ПОДПИСИ КРИПТОПРО (клиент подписывает сам)
// =====================================================
router.get('/documents/:id/sign/cryptopro/prepare', authMiddleware, requireDocumentAccess('view'), async (req, res) => {
    try {
        const { id } = req.params;
        const check = await canSign(id, req.userId, req.user?.is_super_admin);
        if (!check.allowed) {
            return res.status(403).json({ error: check.reason, current_step: check.current_step || null });
        }

        const version = await getLatestVersion({ query }, id);
        if (!version || !version.file_uri) {
            return res.status(400).json({ error: 'У документа нет версии файла для подписания' });
        }

        const { fileHash } = getVersionFileInfo(version);
        if (!fileHash) {
            return res.status(400).json({ error: 'Не удалось вычислить хэш файла версии документа' });
        }

        const payloadToSign = buildCryptoProPayload({
            documentId: Number(id),
            versionId: version.id,
            userId: req.userId,
            fileHash,
            hashAlgorithm: 'SHA-256'
        });
        const payloadHash = crypto.createHash('sha256').update(payloadToSign).digest('hex');

        res.json({
            provider: 'cryptopro',
            status: getCryptoProStatus(),
            document: { id: check.document.id, title: check.document.title, status: check.document.status },
            version: { id: version.id, version_number: version.version_number, file_name: version.file_name },
            file_hash: fileHash,
            hash_algorithm: 'SHA-256',
            payload_to_sign: payloadToSign,
            payload_hash: payloadHash,
            payload_to_sign_base64: Buffer.from(payloadToSign, 'utf8').toString('base64'),
            note: 'Подпись формируется на стороне клиента (CryptoPro Browser Plug-in/CSP). На сервер передаётся CMS/CAdES подпись и данные сертификата.'
        });
    } catch (error) {
        console.error('CryptoPro prepare error:', error);
        res.status(500).json({ error: 'Не удалось подготовить данные для подписи' });
    }
});

// =====================================================
// ПОДПИСАТЬ ДОКУМЕНТ (простая внутренняя подпись)
// =====================================================
router.post('/documents/:id/sign', authMiddleware, requireDocumentAccess('view'), async (req, res) => {
    try {
        const { id } = req.params;
        const { comment = null } = req.body || {};

        const check = await canSign(id, req.userId, req.user?.is_super_admin);
        if (!check.allowed) {
            return res.status(403).json({ error: check.reason, current_step: check.current_step });
        }

        const result = await transaction(async (client) => {
            const existingSig = await client.query(
                `SELECT id FROM document_signatures
                 WHERE document_id = $1 AND user_id = $2
                 AND version_id IN (SELECT id FROM document_versions
                                    WHERE document_id = $1
                                    ORDER BY version_number DESC LIMIT 1)`,
                [id, req.userId]
            );
            if (existingSig.rows.length > 0) {
                throw new Error('Вы уже подписали этот документ');
            }

            const versionResult = await client.query(
                `SELECT id, file_uri FROM document_versions
                 WHERE document_id = $1
                 ORDER BY version_number DESC LIMIT 1`,
                [id]
            );
            const version = versionResult.rows[0] || null;
            const versionId = version?.id || null;

            let fileHash = null;
            if (version?.file_uri) {
                try {
                    fileHash = getVersionFileInfo(version).fileHash;
                } catch (e) {
                    throw new Error('Некорректный путь файла версии');
                }
            }

            const signedAt = new Date().toISOString();
            const { payload_hash, signature_value } = signDocument({
                documentId: Number(id),
                versionId,
                userId: req.userId,
                fileHash,
                signedAt
            });

            const signatureRow = await insertSimpleSignature(client, {
                documentId: id,
                versionId,
                userId: req.userId,
                ip: req.ip || null,
                userAgent: req.headers['user-agent'] || null,
                fileHash,
                signedAt,
                payload_hash,
                signature_value
            });

            const routeResult = await client.query(
                `SELECT * FROM document_routes
                 WHERE document_id = $1
                 ORDER BY id DESC LIMIT 1
                 FOR UPDATE`,
                [id]
            );
            const route = routeResult.rows[0];
            const steps = route.route_data.steps || [];
            const currentStepIndex = steps.findIndex(s => s.status === 'pending');
            if (currentStepIndex === -1) throw new Error('Не найден активный шаг для обновления');

            steps[currentStepIndex] = {
                ...steps[currentStepIndex],
                status: 'approved',
                comment: comment || 'Подписано (простая подпись)',
                completed_at: new Date().toISOString()
            };

            await client.query(
                `UPDATE document_routes SET route_data = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
                [JSON.stringify({ ...route.route_data, steps }), route.id]
            );

            const nextStep = steps[currentStepIndex + 1];
            const isFinished = !nextStep;
            let newStatus = 'on_approval';
            if (isFinished) newStatus = 'signed';
            assertTransition(check.document.status, newStatus);

            const docUpdate = await client.query(
                `UPDATE documents SET status = $1, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2 RETURNING *`,
                [newStatus, id]
            );

            return { signature: signatureRow, document: docUpdate.rows[0], nextStep, isFinished };
        });

        await notifyAfterSign(result, id);
        res.status(201).json({ success: true, signature: result.signature, document: result.document, next_step: result.nextStep, is_finished: result.isFinished });
    } catch (error) {
        console.error('Sign document error:', error);
        res.status(400).json({ error: error.message });
    }
});

// =====================================================
// ПОДПИСАТЬ ДОКУМЕНТ (КриптоПро / CAdES) — заготовка
// =====================================================
router.post('/documents/:id/sign/cryptopro', authMiddleware, requireDocumentAccess('view'), async (req, res) => {
    try {
        const { id } = req.params;
        const {
            comment = null,
            cms_signature,
            signature_format = 'cades_bes',
            cert_subject = null,
            cert_issuer = null,
            cert_serial = null,
            cert_thumbprint = null,
            cert_valid_from = null,
            cert_valid_to = null,
            hash_algorithm = 'SHA-256',
            signed_payload_hash = null
        } = req.body || {};

        const status = getCryptoProStatus();
        if (!status.enabled) {
            return res.status(503).json({ error: 'Интеграция КриптоПро отключена на сервере (CRYPTOPRO_ENABLED!=true)', status });
        }
        if (!cms_signature || String(cms_signature).trim().length < 20) {
            return res.status(400).json({ error: 'Не передана CMS/CAdES подпись (cms_signature)' });
        }

        const check = await canSign(id, req.userId, req.user?.is_super_admin);
        if (!check.allowed) {
            return res.status(403).json({ error: check.reason, current_step: check.current_step });
        }

        const result = await transaction(async (client) => {
            const existingSig = await client.query(
                `SELECT id FROM document_signatures
                 WHERE document_id = $1 AND user_id = $2
                 AND version_id IN (SELECT id FROM document_versions
                                    WHERE document_id = $1
                                    ORDER BY version_number DESC LIMIT 1)`,
                [id, req.userId]
            );
            if (existingSig.rows.length > 0) {
                throw new Error('Вы уже подписали этот документ');
            }

            const versionResult = await client.query(
                `SELECT id, version_number, file_uri FROM document_versions
                 WHERE document_id = $1
                 ORDER BY version_number DESC LIMIT 1`,
                [id]
            );
            const version = versionResult.rows[0] || null;
            const versionId = version?.id || null;
            if (!version?.file_uri) throw new Error('У документа нет версии файла для подписания');

            let fileHash = null;
            try {
                fileHash = getVersionFileInfo(version).fileHash;
            } catch (e) {
                throw new Error('Некорректный путь файла версии');
            }
            if (!fileHash) throw new Error('Не удалось вычислить хэш файла версии документа');

            const payloadToSign = buildCryptoProPayload({
                documentId: Number(id),
                versionId,
                userId: req.userId,
                fileHash,
                hashAlgorithm
            });
            const expectedPayloadHash = crypto.createHash('sha256').update(payloadToSign).digest('hex');
            if (signed_payload_hash && String(signed_payload_hash) !== expectedPayloadHash) {
                throw new Error('Хэш подписываемых данных не совпадает с текущей версией документа');
            }

            const verification = await verifyCryptoProSignature({
                signedHash: fileHash,
                cmsSignature: cms_signature,
                certSubject: cert_subject,
                certSerial: cert_serial
            });

            // В режиме scaffold без серверной проверки разрешаем сохранить подпись,
            // но помечаем как pending/not_configured (не "valid").
            const signedAt = new Date().toISOString();
            const signatureRow = await insertCryptoProSignature(client, {
                documentId: id,
                versionId,
                userId: req.userId,
                ip: req.ip || null,
                userAgent: req.headers['user-agent'] || null,
                fileHash,
                signedAt,
                expectedPayloadHash,
                signatureFormat: signature_format || 'cades_bes',
                hashAlgorithm: hash_algorithm || 'SHA-256',
                certSubject: cert_subject,
                certIssuer: cert_issuer,
                certSerial: cert_serial,
                certThumbprint: cert_thumbprint,
                certValidFrom: cert_valid_from || null,
                certValidTo: cert_valid_to || null,
                cmsSignature: cms_signature,
                verification,
                signedPayloadHash: signed_payload_hash || expectedPayloadHash
            });

            const routeResult = await client.query(
                `SELECT * FROM document_routes
                 WHERE document_id = $1
                 ORDER BY id DESC LIMIT 1
                 FOR UPDATE`,
                [id]
            );
            const route = routeResult.rows[0];
            const steps = route.route_data.steps || [];
            const currentStepIndex = steps.findIndex(s => s.status === 'pending');
            if (currentStepIndex === -1) throw new Error('Не найден активный шаг для обновления');

            const certLabel = cert_subject ? ` (${cert_subject})` : '';
            steps[currentStepIndex] = {
                ...steps[currentStepIndex],
                status: 'approved',
                comment: comment || `Подписано ЭЦП (КриптоПро)${certLabel}`,
                completed_at: new Date().toISOString()
            };

            await client.query(
                `UPDATE document_routes SET route_data = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
                [JSON.stringify({ ...route.route_data, steps }), route.id]
            );

            const nextStep = steps[currentStepIndex + 1];
            const isFinished = !nextStep;
            let newStatus = 'on_approval';
            if (isFinished) newStatus = 'signed';
            assertTransition(check.document.status, newStatus);

            const docUpdate = await client.query(
                `UPDATE documents SET status = $1, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2 RETURNING *`,
                [newStatus, id]
            );

            return { signature: signatureRow, document: docUpdate.rows[0], nextStep, isFinished, verification };
        });

        await notifyAfterSign(result, id);
        res.status(201).json({
            success: true,
            signature: result.signature,
            verification: result.verification,
            document: result.document,
            next_step: result.nextStep,
            is_finished: result.isFinished
        });
    } catch (error) {
        console.error('CryptoPro sign error:', error);
        res.status(400).json({ error: error.message });
    }
});


async function hasCryptoProColumns(client) {
    // cache on function
    if (hasCryptoProColumns._cached !== undefined) return hasCryptoProColumns._cached;
    const r = await client.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_name = 'document_signatures' AND column_name = 'signature_provider'`
    );
    hasCryptoProColumns._cached = r.rows.length > 0;
    return hasCryptoProColumns._cached;
}

async function insertSimpleSignature(client, payload) {
    const extended = await hasCryptoProColumns(client);
    if (extended) {
        const sigResult = await client.query(
            `INSERT INTO document_signatures
             (document_id, version_id, user_id, signature_type, ip_address, user_agent,
              file_hash, signed_at, payload_hash, signature_value,
              signature_provider, signature_format, hash_algorithm, verification_status, verification_message, verified_at, signed_payload_hash)
             VALUES ($1,$2,$3,'simple',$4,$5,$6,$7,$8,$9,'internal','simple_hmac','SHA-256','valid',$10,$11,$12)
             RETURNING *`,
            [
                payload.documentId, payload.versionId, payload.userId, payload.ip, payload.userAgent,
                payload.fileHash, payload.signedAt, payload.payload_hash, payload.signature_value,
                'Внутренняя простая подпись (HMAC) подтверждена сервером', payload.signedAt, payload.payload_hash
            ]
        );
        return sigResult.rows[0];
    }

    const sigResult = await client.query(
        `INSERT INTO document_signatures
         (document_id, version_id, user_id, signature_type, ip_address, user_agent, file_hash, signed_at, payload_hash, signature_value)
         VALUES ($1,$2,$3,'simple',$4,$5,$6,$7,$8,$9)
         RETURNING *`,
        [
            payload.documentId, payload.versionId, payload.userId, payload.ip, payload.userAgent,
            payload.fileHash, payload.signedAt, payload.payload_hash, payload.signature_value
        ]
    );
    return sigResult.rows[0];
}

async function insertCryptoProSignature(client, payload) {
    const extended = await hasCryptoProColumns(client);
    if (!extended) {
        throw new Error('Не применена миграция 014_cryptopro_signature_scaffold.sql (нет полей для ЭЦП КриптоПро)');
    }
    const sigResult = await client.query(
        `INSERT INTO document_signatures
         (document_id, version_id, user_id, signature_type, ip_address, user_agent,
          file_hash, signed_at, payload_hash, signature_value,
          signature_provider, signature_format, hash_algorithm,
          cert_subject, cert_issuer, cert_serial, cert_thumbprint, cert_valid_from, cert_valid_to,
          signature_data, verification_status, verification_message, verified_at, signed_payload_hash)
         VALUES ($1,$2,$3,'cades',$4,$5,$6,$7,$8,$9,'cryptopro',$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
         RETURNING *`,
        [
            payload.documentId,
            payload.versionId,
            payload.userId,
            payload.ip,
            payload.userAgent,
            payload.fileHash,
            payload.signedAt,
            payload.expectedPayloadHash,
            null,
            payload.signatureFormat || 'cades_bes',
            String(payload.hashAlgorithm || 'SHA-256').toUpperCase(),
            payload.certSubject,
            payload.certIssuer,
            payload.certSerial,
            payload.certThumbprint,
            payload.certValidFrom || null,
            payload.certValidTo || null,
            String(payload.cmsSignature),
            payload.verification.status || 'pending',
            payload.verification.message || 'CAdES подпись сохранена',
            payload.verification.verified ? payload.signedAt : null,
            payload.signedPayloadHash || payload.expectedPayloadHash
        ]
    );
    return sigResult.rows[0];
}

// =====================================================
// СПИСОК ПОДПИСЕЙ ДОКУМЕНТА
// =====================================================
router.get('/documents/:id/signatures', authMiddleware, requireDocumentAccess('view'), async (req, res) => {
    try {
        const { id } = req.params;
        const result = await query(
            `SELECT ds.*,
                    u.surname, u.name, u.patronymic, u.avatar_uri,
                    p.name as post_name,
                    d.name as department_name,
                    dv.version_number
             FROM document_signatures ds
             LEFT JOIN users u ON ds.user_id = u.id
             LEFT JOIN posts p ON u.post_id = p.id
             LEFT JOIN departments d ON u.department_id = d.id
             LEFT JOIN document_versions dv ON ds.version_id = dv.id
             WHERE ds.document_id = $1
             ORDER BY ds.signed_at ASC`,
            [id]
        );

        const signatures = result.rows.map(s => ({
            ...s,
            ...pickSignatureColumns(s),
            user_full_name: `${s.surname || ''} ${s.name || ''} ${s.patronymic || ''}`.trim(),
            is_current_user: s.user_id === req.userId
        }));

        res.json({ signatures });
    } catch (error) {
        console.error('Get signatures error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// =====================================================
// МОЯ ПОДПИСЬ
// =====================================================
router.get('/documents/:id/my-signature', authMiddleware, requireDocumentAccess('view'), async (req, res) => {
    try {
        const { id } = req.params;
        const result = await query(
            `SELECT ds.*, dv.version_number
             FROM document_signatures ds
             LEFT JOIN document_versions dv ON ds.version_id = dv.id
             WHERE ds.document_id = $1 AND ds.user_id = $2
             ORDER BY ds.signed_at DESC
             LIMIT 1`,
            [id, req.userId]
        );
        const row = result.rows[0] || null;
        res.json({ has_signature: result.rows.length > 0, signature: row ? { ...row, ...pickSignatureColumns(row) } : null });
    } catch (error) {
        console.error('Get my signature error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// =====================================================
// МОЖНО ЛИ ПОДПИСАТЬ
// =====================================================
router.get('/documents/:id/can-sign', authMiddleware, requireDocumentAccess('view'), async (req, res) => {
    try {
        const { id } = req.params;
        const check = await canSign(id, req.userId, req.user?.is_super_admin);
        res.json({
            allowed: check.allowed,
            reason: check.reason || null,
            current_step: check.current_step || null,
            cryptopro: getCryptoProStatus()
        });
    } catch (error) {
        console.error('Check can sign error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// =====================================================
// ОТОЗВАТЬ ПОДПИСЬ
// =====================================================
router.delete('/documents/:docId/signatures/:sigId', authMiddleware, requireDocumentAccess('view'), async (req, res) => {
    try {
        const { docId, sigId } = req.params;
        const result = await transaction(async (client) => {
            const sigResult = await client.query(
                `SELECT * FROM document_signatures WHERE id = $1 AND document_id = $2`,
                [sigId, docId]
            );
            if (sigResult.rows.length === 0) throw new Error('Подпись не найдена');
            const sig = sigResult.rows[0];

            if (sig.user_id !== req.userId && !req.user?.is_super_admin) {
                throw new Error('Нет прав на отзыв этой подписи');
            }

            const docResult = await client.query(`SELECT status FROM documents WHERE id = $1`, [docId]);
            if (!docResult.rows.length || docResult.rows[0].status === 'archived') {
                throw new Error('Нельзя отозвать подпись из архивного документа');
            }

            await client.query(`DELETE FROM document_signatures WHERE id = $1`, [sigId]);

            const routeResult = await client.query(
                `SELECT * FROM document_routes
                 WHERE document_id = $1
                 ORDER BY id DESC LIMIT 1
                 FOR UPDATE`,
                [docId]
            );

            if (routeResult.rows.length > 0) {
                const route = routeResult.rows[0];
                const steps = route.route_data.steps || [];
                const stepIndex = steps.findIndex(s => s.user_id === sig.user_id && s.status === 'approved');
                if (stepIndex !== -1) {
                    steps[stepIndex] = { ...steps[stepIndex], status: 'pending', comment: null, completed_at: null };
                    await client.query(
                        `UPDATE document_routes SET route_data = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
                        [JSON.stringify({ ...route.route_data, steps }), route.id]
                    );
                    assertTransition(docResult.rows[0].status, 'on_approval');
                    await client.query(
                        `UPDATE documents SET status = 'on_approval', updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
                        [docId]
                    );
                }
            }
            return sig;
        });

        res.json({ success: true, signature: result });
    } catch (error) {
        console.error('Revoke signature error:', error);
        res.status(400).json({ error: error.message });
    }
});

// =====================================================
// ПРОВЕРКА ПОДПИСИ
// =====================================================
router.get('/documents/:docId/signatures/:sigId/verify', authMiddleware, requireDocumentAccess('view'), async (req, res) => {
    try {
        const { docId, sigId } = req.params;
        const sigResult = await query(
            `SELECT ds.*, dv.file_uri as version_file_uri
             FROM document_signatures ds
             LEFT JOIN document_versions dv ON ds.version_id = dv.id
             WHERE ds.id = $1 AND ds.document_id = $2`,
            [sigId, docId]
        );
        if (sigResult.rows.length === 0) {
            return res.status(404).json({ error: 'Подпись не найдена' });
        }
        const sig = { ...sigResult.rows[0], ...pickSignatureColumns(sigResult.rows[0]) };

        if (!sig.file_hash || !sig.version_file_uri) {
            return res.json({ verified: null, message: 'Проверка невозможна: нет данных о файле или хэше' });
        }

        let currentHash;
        try {
            const filePath = resolvePublicUri(path.join(__dirname, '../../public'), sig.version_file_uri);
            currentHash = calculateFileHash(filePath);
        } catch (e) {
            return res.json({ verified: false, message: 'Некорректный путь подписанного файла' });
        }
        const hashMatches = currentHash === sig.file_hash;

        // CryptoPro / CAdES
        if (sig.signature_provider === 'cryptopro' || sig.signature_type === 'cades') {
            const cryptoCheck = await verifyCryptoProSignature({
                signedHash: sig.file_hash,
                cmsSignature: sig.signature_data,
                certSubject: sig.cert_subject,
                certSerial: sig.cert_serial
            });
            return res.json({
                verified: cryptoCheck.verified && hashMatches,
                provider: 'cryptopro',
                verification_status: cryptoCheck.status,
                crypto: cryptoCheck,
                file_hash_valid: hashMatches,
                stored_hash: sig.file_hash,
                current_hash: currentHash,
                message: !hashMatches
                    ? 'Подпись НЕдействительна: файл был изменён после подписания'
                    : (cryptoCheck.message || 'Проверка ЭЦП выполнена')
            });
        }

        // Простая подпись (legacy/текущая)
        if (!sig.signature_value || !sig.payload_hash) {
            return res.json({
                verified: hashMatches,
                legacy: true,
                provider: 'internal',
                stored_hash: sig.file_hash,
                current_hash: currentHash,
                message: hashMatches
                    ? 'Хэш файла совпадает (устаревшая подпись без HMAC)'
                    : 'Подпись НЕдействительна: файл был изменён после подписания'
            });
        }

        const hmacValid = verifyDocumentSignature(sig);
        const payload = buildSignaturePayload({
            documentId: sig.document_id,
            versionId: sig.version_id,
            userId: sig.user_id,
            fileHash: sig.file_hash,
            signedAt: sig.signed_at ? new Date(sig.signed_at).toISOString() : ''
        });
        const expectedPayloadHash = crypto.createHash('sha256').update(payload).digest('hex');
        const payloadMatches = expectedPayloadHash === sig.payload_hash;
        const verified = hmacValid === true && payloadMatches && hashMatches;

        res.json({
            verified,
            provider: 'internal',
            hmac_valid: hmacValid,
            payload_valid: payloadMatches,
            file_hash_valid: hashMatches,
            stored_hash: sig.file_hash,
            current_hash: currentHash,
            message: verified
                ? 'Подпись действительна: HMAC и хэш файла совпадают'
                : 'Подпись НЕдействительна: HMAC или хэш файла не совпадает'
        });
    } catch (error) {
        console.error('Verify signature error:', error);
        res.status(500).json({ error: 'Ошибка проверки подписи' });
    }
});

module.exports = router;
