-- 014_cryptopro_signature_scaffold.sql
-- Заготовка под ЭЦП КриптоПро (CAdES). Не ломает существующую простую подпись.

ALTER TABLE document_signatures
    ADD COLUMN IF NOT EXISTS signature_provider VARCHAR(32) NOT NULL DEFAULT 'internal',
    ADD COLUMN IF NOT EXISTS signature_format VARCHAR(32),
    ADD COLUMN IF NOT EXISTS hash_algorithm VARCHAR(32) NOT NULL DEFAULT 'SHA-256',
    ADD COLUMN IF NOT EXISTS cert_subject TEXT,
    ADD COLUMN IF NOT EXISTS cert_issuer TEXT,
    ADD COLUMN IF NOT EXISTS cert_serial VARCHAR(255),
    ADD COLUMN IF NOT EXISTS cert_thumbprint VARCHAR(255),
    ADD COLUMN IF NOT EXISTS cert_valid_from TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS cert_valid_to TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS signature_data TEXT,
    ADD COLUMN IF NOT EXISTS signature_file_uri VARCHAR(500),
    ADD COLUMN IF NOT EXISTS verification_status VARCHAR(32) NOT NULL DEFAULT 'not_checked',
    ADD COLUMN IF NOT EXISTS verification_message TEXT,
    ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS signed_payload_hash VARCHAR(255);

COMMENT ON COLUMN document_signatures.signature_provider IS 'internal | cryptopro';
COMMENT ON COLUMN document_signatures.signature_format IS 'simple_hmac | cades_bes | cades_t | cades_x_long_type_1';
COMMENT ON COLUMN document_signatures.signature_data IS 'CMS/PKCS#7 подпись в base64 (для ЭЦП) или служебные данные';
COMMENT ON COLUMN document_signatures.verification_status IS 'not_checked | pending | valid | invalid | not_configured';

CREATE INDEX IF NOT EXISTS idx_document_signatures_provider ON document_signatures(signature_provider);
CREATE INDEX IF NOT EXISTS idx_document_signatures_thumbprint ON document_signatures(cert_thumbprint);
