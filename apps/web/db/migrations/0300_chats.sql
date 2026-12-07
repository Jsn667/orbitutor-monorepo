-- WS2a: chat records (src/store/pg/chats.ts).
--
-- `record` is the whole ChatRecord as JSON text. It is type json, not jsonb:
-- json keeps the text exactly as written (key order, escapes such as \u0000
-- and lone surrogates, which jsonb rejects), so a record reads back
-- byte-identical. Inline base64 images are not stored here: the adapter
-- replaces each with an `lh-blob:img/<sha256>` reference and stores the bytes
-- in the blob store (u/<userId>/img/<sha256>). chat_images lists the blobs
-- each chat refers to (snapshot_id = the sha256 of the bytes; w/h only for
-- ChatRecord.imageSnapshots entries).
--
-- Record columns use lz4 TOAST compression: a whole-record rewrite of a
-- 355 kB chat costs ~29 ms with lz4 against ~93 ms with the default pglz
-- (measured on the test cluster; ~20 ms of either is the round trip).

CREATE TABLE chats (
	user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
	id text NOT NULL,
	kind text NOT NULL,
	title text NOT NULL,
	record json COMPRESSION lz4 NOT NULL,
	created_at timestamptz,
	updated_at timestamptz,
	PRIMARY KEY (user_id, id)
);
CREATE INDEX chats_user_updated ON chats (user_id, updated_at DESC);

CREATE TABLE chat_images (
	user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
	chat_id text NOT NULL,
	snapshot_id text NOT NULL,
	mime text NOT NULL,
	w int,
	h int,
	r2_key text NOT NULL,
	PRIMARY KEY (user_id, chat_id, snapshot_id),
	FOREIGN KEY (user_id, chat_id) REFERENCES chats (user_id, id) ON DELETE CASCADE
);
CREATE INDEX chat_images_user_key ON chat_images (user_id, r2_key);

ALTER TABLE chats ENABLE ROW LEVEL SECURITY;
CREATE POLICY chats_own_rows ON chats
	USING (user_id = current_setting('app.user_id', true));

ALTER TABLE chat_images ENABLE ROW LEVEL SECURITY;
CREATE POLICY chat_images_own_rows ON chat_images
	USING (user_id = current_setting('app.user_id', true));
