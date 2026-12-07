-- WS6: hosted uploads (src/server/hosted/uploads.ts). A row is created
-- 'pending' by POST /api/uploads/presign and becomes 'ready' once
-- POST /api/uploads/finalize has checked the stored object's size, magic
-- bytes and sha256. The object lives at r2_key = u/<user_id>/uploads/<id>/<name>.

CREATE TABLE uploads (
	user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
	id text NOT NULL,
	name text NOT NULL,
	mime text NOT NULL,
	size bigint NOT NULL CHECK (size >= 0),
	-- The client's sha256 (hex) given at presign, if any; after finalize, the
	-- verified sha256 of the stored bytes.
	sha256 text,
	r2_key text NOT NULL,
	status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready')),
	created_at timestamptz NOT NULL DEFAULT now(),
	finalized_at timestamptz,
	PRIMARY KEY (user_id, id)
);

CREATE INDEX uploads_user_created_idx ON uploads (user_id, created_at DESC);

ALTER TABLE uploads ENABLE ROW LEVEL SECURITY;
CREATE POLICY uploads_own_rows ON uploads
	USING (user_id = current_setting('app.user_id', true))
	WITH CHECK (user_id = current_setting('app.user_id', true));
