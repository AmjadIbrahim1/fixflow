-- ---------------------------------------------------------------------------
-- uuidv7(): time-ordered UUID generation.
--
-- PostgreSQL 18 ships uuidv7(); 17 and earlier do not. This function provides
-- it so primary keys stay time-sortable (compact B-tree indexes, cheap cursor
-- pagination) on any supported version.
--
-- Layout per RFC 9562:
--   bytes 0-5  48-bit big-endian Unix milliseconds
--   byte  6    version nibble (0111) in the high bits
--   bytes 7-8  random, with variant (10) in the high bits of byte 8
--   bytes 9-15 random
--
-- Ordering across milliseconds is guaranteed; the tail within a single
-- millisecond is random. So ids sort by coarse creation time, but `order by id`
-- is NOT insertion order for rows written in the same millisecond. Cursor
-- pagination therefore orders by `(created_at, id)`, never by `id` alone.
-- The application's uuidv7 (packages/shared) is monotonic within a millisecond
-- because the library keeps a counter; ids created by this SQL default are not.
-- Do not depend on within-millisecond ordering anywhere.
-- ---------------------------------------------------------------------------

-- The backport is created only where it is needed. On PostgreSQL 18 the built-in
-- cannot be replaced at all: `CREATE OR REPLACE FUNCTION` requires owning the
-- function it replaces, and the built-in belongs to the system. Nothing in the
-- schema calls `public.uuidv7()` by name — every column default says `uuidv7()`,
-- which resolves through `pg_catalog` first — so skipping it on 18 changes
-- nothing. Without this guard the first Neon migration (a PostgreSQL 18 project)
-- stopped at `must be owner of function uuidv7`.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE p.proname = 'uuidv7'
      AND n.nspname = 'pg_catalog'
  ) THEN
    EXECUTE $fn$
      CREATE OR REPLACE FUNCTION public.uuidv7() RETURNS uuid
      LANGUAGE plpgsql
      VOLATILE
      PARALLEL SAFE
      AS $body$
      DECLARE
        ts_bytes   bytea;
        rand_bytes bytea;
        uuid_bytes bytea;
      BEGIN
        -- int8send is 8 bytes big-endian; drop the leading two to keep 6.
        ts_bytes := substring(
          int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3
        );

        -- Reuse the core generator for randomness rather than requiring pgcrypto.
        rand_bytes := substring(uuid_send(gen_random_uuid()) FROM 7 FOR 10);
        uuid_bytes := ts_bytes || rand_bytes;

        -- version 7 -> high nibble of byte 6
        uuid_bytes := set_byte(uuid_bytes, 6, (get_byte(uuid_bytes, 6) & 15) | 112);
        -- RFC 9562 variant -> high bits of byte 8
        uuid_bytes := set_byte(uuid_bytes, 8, (get_byte(uuid_bytes, 8) & 63) | 128);

        RETURN encode(uuid_bytes, 'hex')::uuid;
      END
      $body$;
    $fn$;

    EXECUTE $cm$COMMENT ON FUNCTION public.uuidv7() IS
      'Time-ordered UUIDv7 (RFC 9562). Backport for PostgreSQL < 18.'$cm$;
  END IF;
END
$$;
