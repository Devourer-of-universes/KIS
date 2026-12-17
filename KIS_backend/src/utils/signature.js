const crypto = require('crypto');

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
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { signDocument, verifyDocumentSignature, buildSignaturePayload };
