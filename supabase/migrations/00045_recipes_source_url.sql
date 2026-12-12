-- Migration 00045: recipes.source_url, the web page a recipe was imported from
--
-- WHY THIS EXISTS
--
-- The web app can now import a recipe from a pasted link (issue 154). The
-- recipe keeps the address of the page it was read from, and the recipe page
-- shows it as a link. The iPad already has this column in its local schema
-- (apps/mobile/lib/db/migrations.ts, schema v6); this adds the same column to
-- the server schema.
--
-- RULES (the same as the iPad and apps/web/src/lib/recipe-source-url.ts):
-- NULL, or an http:// or https:// address (any case) of 1 to 2048 characters.
-- The app checks the full shape (no whitespace, no user name or password)
-- before it stores a value; the CHECK repeats the scheme and length part so no
-- other writer can store a javascript: or data: address.
--
-- ACCESS: recipes has no column-level grants (the 00036 policies are row
-- policies for `authenticated`), so the new column follows the existing row
-- policies. Nothing else changes.
--
-- COMPATIBILITY: nullable, no default, no backfill. Existing rows read NULL.
-- The web createRecipe action retries without the column when it is missing
-- (PGRST204 / 42703), so the app works before and after this migration.
--
-- Re-runnable.

ALTER TABLE public.recipes ADD COLUMN IF NOT EXISTS source_url text;

-- Only an http(s) link, at most 2048 characters. Stops a javascript: or data:
-- address from ever reaching the link on the recipe page.
ALTER TABLE public.recipes DROP CONSTRAINT IF EXISTS recipes_source_url_check;
ALTER TABLE public.recipes ADD CONSTRAINT recipes_source_url_check
  CHECK (
    source_url IS NULL
    OR (char_length(source_url) BETWEEN 1 AND 2048 AND source_url ~* '^https?://')
  );

-- ROLLBACK (by hand):
--   ALTER TABLE public.recipes DROP CONSTRAINT IF EXISTS recipes_source_url_check;
--   ALTER TABLE public.recipes DROP COLUMN IF EXISTS source_url;
