-- Expand-only migration: preserve exact 6-column structure of standard 2-level DVHC file
-- Columns from source file: Ma;ParentID;Name;FullName;ShortName;Level
-- Strict rules: keep codes as exact TEXT (preserve leading zeros), never fabricate unit_type

ALTER TABLE administrative_units
  ADD COLUMN IF NOT EXISTS full_name TEXT;

ALTER TABLE administrative_units
  ADD COLUMN IF NOT EXISTS level_code INTEGER;

ALTER TABLE administrative_units
  ALTER COLUMN unit_type DROP NOT NULL;

ALTER TABLE administrative_units
  ALTER COLUMN unit_type SET DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_admin_units_official_code
  ON administrative_units (official_code);

CREATE INDEX IF NOT EXISTS idx_admin_units_level_code_parent
  ON administrative_units (level_code, parent_id);
