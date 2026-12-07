-- WS2a: background job records (src/store/pg/jobs.ts). `record` is the whole
-- JobRecord as JSON text (type json: kept verbatim, see 0300_chats.sql).

CREATE TABLE jobs (
	user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
	id text NOT NULL,
	chat_id text NOT NULL,
	tool_call_id text NOT NULL,
	kind text NOT NULL,
	record json COMPRESSION lz4 NOT NULL,
	created_at timestamptz,
	updated_at timestamptz,
	PRIMARY KEY (user_id, id)
);
CREATE INDEX jobs_user_chat ON jobs (user_id, chat_id);

ALTER TABLE jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY jobs_own_rows ON jobs
	USING (user_id = current_setting('app.user_id', true));
