-- WS2a: plugin agent and task records (src/store/pg/plugin-records.ts).
-- `json` is the record text exactly as the fs adapter writes the file
-- (type json: kept verbatim, see 0300_chats.sql).

CREATE TABLE plugin_agent_records (
	user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
	plugin_id text NOT NULL,
	id text NOT NULL,
	json json COMPRESSION lz4 NOT NULL,
	PRIMARY KEY (user_id, plugin_id, id)
);

CREATE TABLE plugin_task_records (
	user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
	plugin_id text NOT NULL,
	id text NOT NULL,
	json json COMPRESSION lz4 NOT NULL,
	PRIMARY KEY (user_id, plugin_id, id)
);

ALTER TABLE plugin_agent_records ENABLE ROW LEVEL SECURITY;
CREATE POLICY plugin_agent_records_own_rows ON plugin_agent_records
	USING (user_id = current_setting('app.user_id', true));

ALTER TABLE plugin_task_records ENABLE ROW LEVEL SECURITY;
CREATE POLICY plugin_task_records_own_rows ON plugin_task_records
	USING (user_id = current_setting('app.user_id', true));
