ALTER TABLE saved_packages ADD COLUMN codemods_opted_out_at TEXT;

ALTER TABLE package_codemod_run_items ADD COLUMN proposed_commit TEXT;
