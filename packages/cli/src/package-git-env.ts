/** Hooks can pass the calling repo's paths to a command in another checkout.
 * Let Git discover the repo from cwd. Keep user config and transport settings. */
export function packageGitEnv(
	overrides?: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
	const env = { ...process.env, ...overrides }
	for (const name of [
		'GIT_DIR',
		'GIT_COMMON_DIR',
		'GIT_WORK_TREE',
		'GIT_IMPLICIT_WORK_TREE',
		'GIT_INDEX_FILE',
		'GIT_OBJECT_DIRECTORY',
		'GIT_ALTERNATE_OBJECT_DIRECTORIES',
		'GIT_PREFIX',
		'GIT_SHALLOW_FILE',
		'GIT_GRAFT_FILE',
		'GIT_QUARANTINE_PATH',
		'GIT_NAMESPACE',
	])
		delete env[name]
	return env
}
