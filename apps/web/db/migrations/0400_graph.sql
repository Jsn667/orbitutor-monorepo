-- WS2b: the knowledge-graph family (src/store/pg/graph.ts, graph-meta.ts).
--
-- The four append ledgers keep append order in `seq` (one global sequence;
-- order is per user by (user_id, seq)). `json` is the JSON type, not jsonb:
-- it stores the text exactly as written, so a record reads back with the
-- same key order and bytes the fs ledger line had.
--
-- graph_sources and graph_positions keep their map order in `seq` too.
-- graph_meta holds the graph-family singletons by key: 'format' (the format
-- stamp, {version}), 'render_settings' and 'source_organization'.

CREATE TABLE graph_nodes (
	user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
	seq bigserial NOT NULL,
	node_id text NOT NULL,
	json json NOT NULL,
	PRIMARY KEY (user_id, seq)
);

CREATE TABLE graph_chains (
	user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
	seq bigserial NOT NULL,
	json json NOT NULL,
	PRIMARY KEY (user_id, seq)
);

CREATE TABLE graph_checkpoints (
	user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
	seq bigserial NOT NULL,
	json json NOT NULL,
	PRIMARY KEY (user_id, seq)
);

CREATE TABLE graph_coverage (
	user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
	seq bigserial NOT NULL,
	json json NOT NULL,
	PRIMARY KEY (user_id, seq)
);

CREATE TABLE graph_sources (
	user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
	id text NOT NULL,
	seq bigserial NOT NULL,
	json json NOT NULL,
	PRIMARY KEY (user_id, id)
);
CREATE INDEX graph_sources_user_seq ON graph_sources (user_id, seq);

CREATE TABLE graph_positions (
	user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
	node_id text NOT NULL,
	seq bigserial NOT NULL,
	x double precision NOT NULL,
	y double precision NOT NULL,
	PRIMARY KEY (user_id, node_id)
);
CREATE INDEX graph_positions_user_seq ON graph_positions (user_id, seq);

CREATE TABLE graph_meta (
	user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
	key text NOT NULL,
	json json NOT NULL,
	PRIMARY KEY (user_id, key)
);

ALTER TABLE graph_nodes ENABLE ROW LEVEL SECURITY;
CREATE POLICY graph_nodes_own_rows ON graph_nodes
	USING (user_id = current_setting('app.user_id', true));

ALTER TABLE graph_chains ENABLE ROW LEVEL SECURITY;
CREATE POLICY graph_chains_own_rows ON graph_chains
	USING (user_id = current_setting('app.user_id', true));

ALTER TABLE graph_checkpoints ENABLE ROW LEVEL SECURITY;
CREATE POLICY graph_checkpoints_own_rows ON graph_checkpoints
	USING (user_id = current_setting('app.user_id', true));

ALTER TABLE graph_coverage ENABLE ROW LEVEL SECURITY;
CREATE POLICY graph_coverage_own_rows ON graph_coverage
	USING (user_id = current_setting('app.user_id', true));

ALTER TABLE graph_sources ENABLE ROW LEVEL SECURITY;
CREATE POLICY graph_sources_own_rows ON graph_sources
	USING (user_id = current_setting('app.user_id', true));

ALTER TABLE graph_positions ENABLE ROW LEVEL SECURITY;
CREATE POLICY graph_positions_own_rows ON graph_positions
	USING (user_id = current_setting('app.user_id', true));

ALTER TABLE graph_meta ENABLE ROW LEVEL SECURITY;
CREATE POLICY graph_meta_own_rows ON graph_meta
	USING (user_id = current_setting('app.user_id', true));
