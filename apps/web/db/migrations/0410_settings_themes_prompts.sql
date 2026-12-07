-- WS2b: the settings record, custom themes and prompt overrides
-- (src/store/pg/settings.ts, themes.ts, prompt-overrides.ts).
--
-- settings.record is jsonb (docs/web-app/PLAN.md "Postgres schema").
-- themes.json is the JSON type: the theme file as written.

CREATE TABLE settings (
	user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
	record jsonb NOT NULL
);

CREATE TABLE themes (
	user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
	id text NOT NULL,
	json json NOT NULL,
	PRIMARY KEY (user_id, id)
);

CREATE TABLE prompt_overrides (
	user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
	path text NOT NULL,
	text text NOT NULL,
	PRIMARY KEY (user_id, path)
);

ALTER TABLE settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY settings_own_rows ON settings
	USING (user_id = current_setting('app.user_id', true));

ALTER TABLE themes ENABLE ROW LEVEL SECURITY;
CREATE POLICY themes_own_rows ON themes
	USING (user_id = current_setting('app.user_id', true));

ALTER TABLE prompt_overrides ENABLE ROW LEVEL SECURITY;
CREATE POLICY prompt_overrides_own_rows ON prompt_overrides
	USING (user_id = current_setting('app.user_id', true));
