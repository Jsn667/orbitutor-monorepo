-- WS3: per-user leases (src/server/hosted/lease.ts, spike
-- docs/web-app/spikes/ws03-fly-replay.md). One row per user: the machine
-- (FLY_MACHINE_ID) and process (boot_id, random per boot) that holds the
-- user, the fencing epoch (bumped on every claim) and the expiry, always
-- compared against the database clock.
--
-- Access model. The lease logic must read and write leases of any user (the
-- non-owner looks up the owner to replay; the renewer and the drain touch
-- every lease this process holds in one statement). The app role therefore
-- gets NO privilege on the table: every access goes through the SECURITY
-- DEFINER functions below, owned by the migration (owner) role, each with a
-- fixed, narrow meaning. The RLS policy stays as the fail-closed default for
-- anyone who is granted the table later.

CREATE TABLE user_leases (
	user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
	machine_id text NOT NULL,
	boot_id text NOT NULL,
	epoch bigint NOT NULL CHECK (epoch > 0),
	expires_at timestamptz NOT NULL
);

ALTER TABLE user_leases ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_leases_own_rows ON user_leases
	USING (user_id = current_setting('app.user_id', true));

-- Default privileges (hosted:db, the test helper) grant the app role DML on
-- every new table. Take that back for this one: functions only.
DO $$
DECLARE grantee_name text;
BEGIN
	FOR grantee_name IN
		SELECT DISTINCT grantee FROM information_schema.role_table_grants
		WHERE table_schema = 'public' AND table_name = 'user_leases' AND grantee <> current_user
	LOOP
		EXECUTE format('REVOKE ALL ON public.user_leases FROM %I', grantee_name);
	END LOOP;
END $$;

-- The current lease of one user (no row: never claimed). `live` and
-- `remaining_ms` use the database clock.
CREATE FUNCTION lease_lookup(p_user text)
RETURNS TABLE (machine_id text, boot_id text, epoch bigint, live boolean, remaining_ms bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
	SELECT l.machine_id, l.boot_id, l.epoch, l.expires_at > now(),
		greatest(0, floor(extract(epoch FROM (l.expires_at - now())) * 1000))::bigint
	FROM public.user_leases l WHERE l.user_id = p_user
$$;

-- Claim a user's lease for (machine, boot) with epoch + 1. Succeeds when the
-- lease is free, expired, or held by the same machine (a restarted process
-- with the same FLY_MACHINE_ID and a new boot_id, or this process re-claiming
-- after it dropped the user). Never takes an unexpired lease of another
-- machine. Returns the lease after the call and whether this call took it.
CREATE FUNCTION lease_claim(p_user text, p_machine text, p_boot text, p_ttl_ms integer)
RETURNS TABLE (claimed boolean, machine_id text, boot_id text, epoch bigint, live boolean, remaining_ms bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
BEGIN
	IF p_ttl_ms IS NULL OR p_ttl_ms < 1000 OR p_ttl_ms > 300000 THEN
		RAISE EXCEPTION 'lease ttl out of range: %', p_ttl_ms;
	END IF;
	IF coalesce(p_machine, '') = '' OR coalesce(p_boot, '') = '' THEN
		RAISE EXCEPTION 'lease machine and boot ids are required';
	END IF;
	RETURN QUERY
	INSERT INTO public.user_leases AS l (user_id, machine_id, boot_id, epoch, expires_at)
	VALUES (p_user, p_machine, p_boot, 1, now() + p_ttl_ms * interval '1 millisecond')
	ON CONFLICT (user_id) DO UPDATE
		SET machine_id = excluded.machine_id, boot_id = excluded.boot_id,
			epoch = l.epoch + 1, expires_at = excluded.expires_at
		WHERE l.expires_at <= now() OR l.machine_id = excluded.machine_id
	RETURNING true, l.machine_id, l.boot_id, l.epoch, true, p_ttl_ms::bigint;
	IF NOT FOUND THEN
		RETURN QUERY SELECT false, f.machine_id, f.boot_id, f.epoch, f.live, f.remaining_ms
		FROM public.lease_lookup(p_user) f;
	END IF;
END
$$;

-- Extend every listed lease this process still holds at the listed epoch.
-- Returns the users renewed; a missing user lost its lease.
CREATE FUNCTION lease_renew(p_machine text, p_boot text, p_users text[], p_epochs bigint[], p_ttl_ms integer)
RETURNS SETOF text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
BEGIN
	IF p_ttl_ms IS NULL OR p_ttl_ms < 1000 OR p_ttl_ms > 300000 THEN
		RAISE EXCEPTION 'lease ttl out of range: %', p_ttl_ms;
	END IF;
	RETURN QUERY
	UPDATE public.user_leases l SET expires_at = now() + p_ttl_ms * interval '1 millisecond'
	FROM unnest(p_users, p_epochs) AS u(user_id, epoch)
	WHERE l.user_id = u.user_id AND l.epoch = u.epoch AND l.machine_id = p_machine AND l.boot_id = p_boot
	RETURNING l.user_id;
END
$$;

-- Release leases this process holds (expires_at = now()), so another
-- machine claims them at once instead of waiting for the TTL.
CREATE FUNCTION lease_release(p_machine text, p_boot text, p_users text[], p_epochs bigint[])
RETURNS SETOF text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
	UPDATE public.user_leases l SET expires_at = now()
	FROM unnest(p_users, p_epochs) AS u(user_id, epoch)
	WHERE l.user_id = u.user_id AND l.epoch = u.epoch AND l.machine_id = p_machine AND l.boot_id = p_boot
	RETURNING l.user_id
$$;

-- The write fence (LeaseFence in src/store/pg/types.ts). Called inside a
-- user's write transaction after `app.user_id` is set: true when
-- (machine, boot, epoch) still holds the lease. FOR SHARE keeps the row
-- locked until that transaction ends, so a concurrent claim waits for the
-- writes to commit and then bumps the epoch.
CREATE FUNCTION lease_fence(p_user text, p_machine text, p_boot text, p_epoch bigint)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
BEGIN
	IF current_setting('app.user_id', true) IS DISTINCT FROM p_user THEN
		RAISE EXCEPTION 'lease fence outside the user''s transaction';
	END IF;
	PERFORM 1 FROM public.user_leases l
	WHERE l.user_id = p_user AND l.machine_id = p_machine AND l.boot_id = p_boot AND l.epoch = p_epoch
	FOR SHARE;
	RETURN FOUND;
END
$$;
