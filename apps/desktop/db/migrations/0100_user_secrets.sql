-- WS4: per-user envelope encryption (src/server/hosted/crypto.ts).
-- user_deks holds each user's data key wrapped by ORBITUTOR_KEK_V<kek_version>
-- (format v1: 0x01 || nonce(12) || ciphertext(32) || tag(16)).
-- user_secrets holds each secret encrypted with that data key
-- (ciphertext = 0x01 || ciphertext || tag(16); nonce = 12 bytes).

CREATE TABLE user_deks (
	-- TODO(WS1): FK — REFERENCES "user"(id) ON DELETE CASCADE once Better Auth's tables exist.
	user_id text PRIMARY KEY,
	kek_version int NOT NULL,
	wrapped_dek bytea NOT NULL,
	created_at timestamptz DEFAULT now()
);

CREATE TABLE user_secrets (
	-- TODO(WS1): FK — REFERENCES "user"(id) ON DELETE CASCADE once Better Auth's tables exist.
	user_id text,
	name text,
	ciphertext bytea NOT NULL,
	nonce bytea NOT NULL,
	updated_at timestamptz DEFAULT now(),
	PRIMARY KEY (user_id, name)
);

ALTER TABLE user_deks ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_deks_own_rows ON user_deks
	USING (user_id = current_setting('app.user_id', true));

ALTER TABLE user_secrets ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_secrets_own_rows ON user_secrets
	USING (user_id = current_setting('app.user_id', true));
