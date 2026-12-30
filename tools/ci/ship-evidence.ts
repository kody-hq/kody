import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Runs from the base commit before installing project dependencies. A signed
// commit identifies the builder who attests to the results. GitHub still
// produces the release artifact and checks it against the previous release.
const repository = 'kody-hq/kody'
const oid = /^[a-f0-9]{40}$/
const ordinary =
	/^(?:docs\/(?:guides|contributing)\/.+\.md|packages\/worker\/(?:start\/.+\.(?:tsx|css)|client\/.+\.(?:tsx?|css))|e2e\/.+\.spec\.ts)$/
const sensitive =
	/admin|auth|billing|checkout|credential|crypto|delet|deploy|destroy|drop|entitlement|infra|membership|migration|payment|permission|policy|private|purge|rbac|schema|secret|server|session|sign[-_]?in|sql|stripe|token|wallet|webhook|wrangler|\.config\.|\/api\//i

function git(cwd: string, ...args: Array<string>) {
	return execFileSync('git', ['--no-replace-objects', ...args], {
		cwd,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
		timeout: 10000,
	}).trimEnd()
}

export function supported(paths: Array<string>) {
	return (
		paths.length > 0 &&
		paths.every(
			(path) =>
				ordinary.test(path) &&
				!sensitive.test(path) &&
				!/[\n\r\\]/.test(path) &&
				!path.startsWith('e2e/ui-verify/'),
		)
	)
}

function scope(cwd: string, base: string, tree: string) {
	if (!oid.test(base) || !oid.test(tree))
		throw new Error('Expected a base commit and a Git tree.')
	// Include both sides of renames. Limit reuse to ordinary files with no
	// removals, mode changes, symlinks or submodules.
	const diff = git(
		cwd,
		'diff',
		'--raw',
		'--no-renames',
		'-z',
		base,
		tree,
		'--',
	).split('\0')
	const changedFiles: Array<string> = []
	let ordinaryFiles = true
	for (let i = 0; i < diff.length - 1; i += 2) {
		if (!/^:(?:000000|100644) 100644 \w+ \w+ [AM]$/.test(diff[i]!))
			ordinaryFiles = false
		changedFiles.push(diff[i + 1]!)
	}
	return {
		base,
		tree,
		changedFiles,
		eligible: ordinaryFiles && supported(changedFiles),
		docsOnly: changedFiles.every((path) => path.startsWith('docs/')),
	}
}

export function stagedScope(cwd: string, base: string) {
	if (
		!oid.test(base) ||
		git(cwd, 'rev-parse', '--verify', base + '^{commit}') !== base ||
		git(cwd, 'merge-base', base, 'HEAD') !== base
	)
		throw new Error('Use the full main commit this branch is based on.')
	if (
		git(cwd, 'diff', '--name-only', '-z', '--') ||
		git(cwd, 'ls-files', '--others', '--exclude-standard', '-z')
	)
		throw new Error('Stage the intended changes and isolate unrelated edits.')
	return scope(cwd, base, git(cwd, 'write-tree'))
}

export function scopeLine(base: string, tree: string) {
	return 'Ship-Inputs: v1 ' + repository + ' ' + base + ' ' + tree
}

export function isShipTest(path: string) {
	return (
		/^(?:e2e\/[\w./-]+\.spec\.ts|(?:packages|tools|e2e)\/[\w./-]+\.(?:node|workers)\.test\.tsx?)$/.test(
			path,
		) &&
		!path.startsWith('e2e/ui-verify/') &&
		!path.split('/').some((part) => !part || part === '.' || part === '..')
	)
}

export function trackedTests(cwd: string, tree: string, tests: Array<string>) {
	if (!tests.length) return true
	if (!tests.every(isShipTest)) return false
	const files = git(cwd, 'ls-tree', '-z', tree, '--', ...tests)
		.split('\0')
		.filter(Boolean)
	return (
		files.length === tests.length &&
		files.every((file) => file.startsWith('100644 blob '))
	)
}

export function hasShipEvidence(
	message: string,
	base: string,
	tree: string,
	docsOnly: boolean,
	verifyTests: (tests: Array<string>) => boolean = () => true,
) {
	const paragraphs = message.trimEnd().split(/\r?\n[ \t]*\r?\n/)
	const lines = paragraphs.pop()!.split(/\r?\n/)
	if (
		paragraphs.some((p) =>
			/^(?:Ship-Inputs|Ship-Risk|Tested-by|Reviewed-by):/im.test(p),
		)
	)
		return false
	if (
		lines.some(
			(line) =>
				line.includes('<fill in>') ||
				!/^(?:Ship-Inputs|Ship-Risk|Tested-by|Reviewed-by|Signed-off-by|Co-authored-by): \S/.test(
					line,
				),
		)
	)
		return false
	if (
		lines.some((line) =>
			/^Tested-by: (?!local-ci; |preview; )|^Reviewed-by: (?!clean-room; )/.test(
				line,
			),
		)
	)
		return false
	const one = (prefix: string, pattern: RegExp, required = true) => {
		const entries = lines.filter((line) => line.startsWith(prefix))
		return entries.length === 0
			? !required
			: entries.length === 1 && pattern.test(entries[0]!.slice(prefix.length))
	}
	if (!one('Ship-Inputs: ', /^v1 /) || !lines.includes(scopeLine(base, tree)))
		return false
	if (!one('Ship-Risk: ', docsOnly ? /^(?:low|medium)$/ : /^medium$/))
		return false
	const check =
		'Tested-by: local-ci; commands=pnpm run ship:check --base ' + base
	const ci = lines.filter((line) => line.startsWith('Tested-by: local-ci'))
	const end = '; result=pass'
	if (ci.length !== 1 || !ci[0]!.startsWith(check) || !ci[0]!.endsWith(end))
		return false
	const [prefix, ...tests] = ci[0]!
		.slice(check.length, -end.length)
		.split(' --test ')
	if (
		prefix ||
		(!docsOnly && !tests.length) ||
		!tests.every(isShipTest) ||
		!verifyTests(tests)
	)
		return false
	if (
		!one(
			'Tested-by: preview',
			/^; where=\S[^;]*; checked=\S[^;]*; result=pass$/,
			!docsOnly,
		)
	)
		return false
	return one(
		'Reviewed-by: clean-room',
		/^; result=(?:clean|fixed [1-9][0-9]*)$/,
		lines.includes('Ship-Risk: medium'),
	)
}

export function checkedBuilderTree(cwd: string, env: NodeJS.ProcessEnv) {
	const { PR_HEAD: head, PR_BASE: base, SHIP_BUILDER_KEYS: keys } = env
	if (
		!keys ||
		env.GITHUB_EVENT_NAME !== 'pull_request' ||
		env.GITHUB_REPOSITORY !== repository ||
		env.PR_REPO !== repository ||
		env.PR_FORK !== 'false' ||
		env.PR_TARGET !== 'main' ||
		env.VALIDATE_NO_CACHE !== 'false' ||
		!head ||
		!oid.test(head) ||
		!base ||
		!oid.test(base)
	)
		return
	const allowed = keys
		.trim()
		.split(/\r?\n/)
		.map((key) => key.trim())
	if (allowed.some((key) => !/^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(key)))
		return
	if (git(cwd, 'rev-parse', 'HEAD^1', 'HEAD^2') !== base + '\n' + head) return
	const tree = git(cwd, 'rev-parse', 'HEAD^{tree}')
	if (tree !== git(cwd, 'rev-parse', head + '^{tree}')) return
	const { eligible, docsOnly, changedFiles } = scope(cwd, base, tree)
	if (!eligible) return
	const raw = git(cwd, 'cat-file', 'commit', head)
	const boundary = raw.indexOf('\n\n')
	if (
		boundary < 0 ||
		!raw
			.slice(0, boundary)
			.split('\n')
			.includes('gpgsig -----BEGIN SSH SIGNATURE-----')
	)
		return
	if (
		!hasShipEvidence(
			raw.slice(boundary + 2),
			base,
			tree,
			docsOnly,
			(tests) =>
				changedFiles.filter(isShipTest).every((path) => tests.includes(path)) &&
				trackedTests(cwd, tree, tests),
		)
	)
		return
	using scratch = mkdtempDisposableSync(join(tmpdir(), 'ship-verify-'))
	const signers = join(scratch.path, 'allowed_signers')
	writeFileSync(
		signers,
		allowed.map((key) => 'builder namespaces="git" ' + key + '\n').join(''),
		{ flag: 'wx', mode: 0o600 },
	)
	git(
		cwd,
		'-c',
		'gpg.format=ssh',
		'-c',
		'gpg.ssh.program=ssh-keygen',
		'-c',
		'gpg.ssh.allowedSignersFile=' + signers,
		'-c',
		'gpg.minTrustLevel=fully',
		'verify-commit',
		head,
	)
	return tree
}

if (import.meta.main) {
	try {
		const tree = checkedBuilderTree(process.cwd(), process.env)
		if (tree && process.env.GITHUB_OUTPUT)
			appendFileSync(process.env.GITHUB_OUTPUT, 'tree=' + tree + '\n')
		console.log(
			tree
				? 'Verified the builder signature, base and checked tree.'
				: 'No matching local validation. Running the standard checks.',
		)
	} catch {
		console.log(
			'Builder verification unavailable. Running the standard checks.',
		)
	}
}
