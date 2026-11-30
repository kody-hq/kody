-- packageGet, packageGetGitRemote, and a non-fast-forward publish look up
-- whether a codemod wrote a package's published commit.
CREATE INDEX IF NOT EXISTS idx_package_codemod_run_items_package_after_commit
	ON package_codemod_run_items (package_id, after_commit);
