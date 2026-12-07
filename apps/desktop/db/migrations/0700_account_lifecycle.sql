-- WS11: account deletion (src/server/hosted/account.ts).
--
-- pending_purges: object-storage prefixes left to delete after an account is
-- deleted (u/<user_id>/ and exports/<user_id>/). audit_log: security events
-- (no PII beyond the user id and a keyed hash of the client IP).
--
-- Both tables must outlive the "user" row they describe, so, unlike every
-- other app table, they have NO foreign key to "user" (decisions log: the
-- deliberate exception). Rows are written in the same transaction as
-- `DELETE FROM "user"`: the deletion and its purge commit together or not at
-- all.
--
-- Access model (as user_leases, 0500): the app role gets NO privilege on
-- either table. Every access goes through the SECURITY DEFINER functions
-- below, owned by the migration role, each with a fixed, narrow meaning. The
-- RLS policies stay as the fail-closed default for anyone granted the tables
-- later.

CREATE TABLE pending_purges (
	id bigserial PRIMARY KEY,
	user_id text NOT NULL,
	prefix text NOT NULL UNIQUE,
	attempts integer NOT NULL DEFAULT 0,
	next_attempt_at timestamptz NOT NULL DEFAULT now(),
	last_error text,
	created_at timestamptz NOT NULL DEFAULT now(),
	CHECK (user_id ~ '^[A-Za-z0-9_-]{1,128}$'),
	CHECK (prefix = 'u/' || user_id || '/' OR prefix = 'exports/' || user_id || '/')
);

CREATE INDEX pending_purges_due ON pending_purges (next_attempt_at);

CREATE TABLE audit_log (
	id bigserial PRIMARY KEY,
	at timestamptz NOT NULL DEFAULT now(),
	user_id text NOT NULL,
	action text NOT NULL CHECK (action ~ '^[a-z][a-z0-9_.]{0,63}$'),
	-- hex HMAC-SHA256 of the client IP (fly-client-ip), or null when unknown.
	ip_hash text CHECK (ip_hash IS NULL OR ip_hash ~ '^[0-9a-f]{64}$')
);

CREATE INDEX audit_log_user_at ON audit_log (user_id, at);

ALTER TABLE pending_purges ENABLE ROW LEVEL SECURITY;
CREATE POLICY pending_purges_own_rows ON pending_purges
	USING (user_id = current_setting('app.user_id', true));

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY audit_log_own_rows ON audit_log
	USING (user_id = current_setting('app.user_id', true));

-- Default privileges grant the app role DML on every new table and sequence.
-- Take that back: functions only.
DO $$
DECLARE r record;
BEGIN
	FOR r IN
		SELECT DISTINCT grantee, table_name FROM information_schema.role_table_grants
		WHERE table_schema = 'public' AND table_name IN ('pending_purges', 'audit_log') AND grantee <> current_user
	LOOP
		EXECUTE format('REVOKE ALL ON public.%I FROM %I', r.table_name, r.grantee);
	END LOOP;
	FOR r IN
		SELECT DISTINCT grantee, object_name AS table_name FROM information_schema.role_usage_grants
		WHERE object_schema = 'public' AND object_name IN ('pending_purges_id_seq', 'audit_log_id_seq') AND grantee <> current_user
	LOOP
		EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM %I', r.table_name, r.grantee);
	END LOOP;
END $$;

-- Queue the purge of the user's two prefixes. Only inside that user's own
-- transaction (app.user_id set), i.e. next to their DELETE FROM "user".
CREATE FUNCTION purge_enqueue_user(p_user text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
	IF current_setting('app.user_id', true) IS DISTINCT FROM p_user THEN
		RAISE EXCEPTION 'purge enqueue outside the user''s transaction';
	END IF;
	INSERT INTO public.pending_purges (user_id, prefix)
	VALUES (p_user, 'u/' || p_user || '/'), (p_user, 'exports/' || p_user || '/')
	ON CONFLICT (prefix) DO UPDATE SET next_attempt_at = now();
END
$$;

-- Take up to p_limit due purges for p_lease_seconds (a crashed worker's rows
-- come back after that). Never returns the prefix of a user that still
-- exists: a live account's objects are never purged.
CREATE FUNCTION purge_claim(p_limit integer, p_lease_seconds integer)
RETURNS TABLE (id bigint, user_id text, prefix text, attempts integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
BEGIN
	IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
		RAISE EXCEPTION 'purge claim limit out of range: %', p_limit;
	END IF;
	IF p_lease_seconds IS NULL OR p_lease_seconds < 1 OR p_lease_seconds > 86400 THEN
		RAISE EXCEPTION 'purge claim lease out of range: %', p_lease_seconds;
	END IF;
	RETURN QUERY
	UPDATE public.pending_purges p SET next_attempt_at = now() + p_lease_seconds * interval '1 second'
	WHERE p.id IN (
		SELECT q.id FROM public.pending_purges q
		WHERE q.next_attempt_at <= now()
			AND NOT EXISTS (SELECT 1 FROM public."user" u WHERE u.id = q.user_id)
		ORDER BY q.next_attempt_at
		LIMIT p_limit
		FOR UPDATE SKIP LOCKED
	)
	RETURNING p.id, p.user_id, p.prefix, p.attempts;
END
$$;

-- The prefix was found empty. Done once p_settle_seconds have passed since
-- the deletion (a presigned PUT issued before it may still land); before
-- that the row is rescheduled for the end of the window. True when removed.
CREATE FUNCTION purge_complete(p_id bigint, p_settle_seconds integer)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
	IF p_settle_seconds IS NULL OR p_settle_seconds < 0 OR p_settle_seconds > 86400 THEN
		RAISE EXCEPTION 'purge settle window out of range: %', p_settle_seconds;
	END IF;
	DELETE FROM public.pending_purges p WHERE p.id = p_id AND p.created_at + p_settle_seconds * interval '1 second' <= now();
	IF FOUND THEN RETURN true; END IF;
	UPDATE public.pending_purges p SET next_attempt_at = p.created_at + p_settle_seconds * interval '1 second' WHERE p.id = p_id;
	RETURN false;
END
$$;

-- An attempt failed: count it, keep a short error text, retry after p_retry_seconds.
CREATE FUNCTION purge_failed(p_id bigint, p_error text, p_retry_seconds integer)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
	IF p_retry_seconds IS NULL OR p_retry_seconds < 0 OR p_retry_seconds > 86400 THEN
		RAISE EXCEPTION 'purge retry delay out of range: %', p_retry_seconds;
	END IF;
	UPDATE public.pending_purges p
	SET attempts = p.attempts + 1, last_error = left(p_error, 500), next_attempt_at = now() + p_retry_seconds * interval '1 second'
	WHERE p.id = p_id;
END
$$;

-- Append an audit entry for the user whose transaction this is.
CREATE FUNCTION audit_record(p_user text, p_action text, p_ip_hash text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
	IF current_setting('app.user_id', true) IS DISTINCT FROM p_user THEN
		RAISE EXCEPTION 'audit record outside the user''s transaction';
	END IF;
	INSERT INTO public.audit_log (user_id, action, ip_hash) VALUES (p_user, p_action, p_ip_hash);
END
$$;
