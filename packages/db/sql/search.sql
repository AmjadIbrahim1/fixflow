-- ---------------------------------------------------------------------------
-- Arabic-aware search primitives (P9-T5).
--
-- Applied as bootstrap SQL — before the Drizzle migrations — because
-- `maintenance_requests.search_text` is a generated column whose expression calls
-- `normalize_arabic()`, and a generated column cannot reference a function that
-- does not exist yet. Everything here is idempotent so `pnpm migrate` can run on
-- every deploy.
--
-- The column itself is part of the Drizzle schema (a migration adds it); this
-- file only owns what Drizzle cannot express: the extensions and the folding
-- rules.
-- ---------------------------------------------------------------------------

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

-- Fold the spelling differences Arabic keyboards produce, so a search finds a
-- name both ways the resident may have typed it:
--   أ إ آ ٱ  -> ا   (hamza/alef forms collapse into a bare alef)
--   ى       -> ي   (alef maqsura becomes ya)
--   ة       -> ه   (ta marbuta becomes ha)
--   ٠…٩     -> 0…9 (Arabic-Indic digits become Latin)
--   diacritics and tatweel are deleted
-- plus Latin diacritics through `unaccent` (Café -> cafe), lower-cased, with runs
-- of whitespace collapsed.
--
-- IMMUTABLE is required for a generated column. `unaccent()` is only STABLE
-- because its dictionary is a table, but this deployment never edits that table;
-- the wrapper is the standard way to index unaccented text.
--
-- `public.unaccent` is qualified on purpose (2026-12-09, restore drill). During
-- `pg_restore` the session runs with an empty search_path, and creating the
-- generated column inlines this function. An unqualified call then failed with
-- "function unaccent(text) does not exist" and took the whole
-- maintenance_requests table — and every foreign key onto it — out of the
-- restore. Qualification makes the dump self-contained.
CREATE OR REPLACE FUNCTION normalize_arabic(input text) RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT btrim(
    regexp_replace(
      translate(
        lower(public.unaccent(coalesce(input, ''))),
        'أإآٱىة٠١٢٣٤٥٦٧٨٩ًٌٍَُِّْـ',
        'اااايه0123456789'
      ),
      '\s+', ' ', 'g'
    )
  );
$$;

COMMENT ON FUNCTION normalize_arabic(text) IS
  'Fold Arabic spelling variants and digits to a comparable form (P9-T5).';
