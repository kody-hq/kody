const { execFileSync } = require('node:child_process')
const { appendFileSync } = require('node:fs')
const { compareShipInputs } = require('./release-inputs.cjs')
const { releasePlan } = require('./release-plan.cjs')

// Windows on Arm builds on main pushes and manual runs only; win x64 covers
// pull requests.
const mainOnlyTargets = [{ platform: 'win', arch: 'arm64' }]

function binariesPlan(eventName) {
	const include = releasePlan({}).matrix.include
	if (eventName !== 'pull_request') return { include }
	return {
		include: include.filter(
			(target) =>
				!mainOnlyTargets.some(
					(skip) =>
						skip.platform === target.platform && skip.arch === target.arch,
				),
		),
	}
}

// A shared module used only by a server needn't start five or six installer
// builds. Always exercise changes to the CLI, desktop, tests for either,
// install inputs and CI itself, even when they don't change shipped bytes.
function binariesUnchanged(eventName, pushBase) {
	if (eventName !== 'pull_request' && eventName !== 'push') return false
	try {
		const git = (...args) => execFileSync('git', args, { encoding: 'utf8' })
		const base = git('rev-parse', 'HEAD^1').trim()
		if (eventName === 'push' && base !== pushBase) return false
		const paths = git('diff', '--no-renames', '--name-only', '-z', base, 'HEAD')
			.split('\0')
			.filter(Boolean)
		if (!paths.some((file) => file.startsWith('packages/shared/'))) return false
		if (
			paths.some(
				(file) =>
					!/^(packages|docs|e2e)\//.test(file) ||
					/^packages\/(desktop|cli)\//.test(file) ||
					file.endsWith('/package.json'),
			)
		)
			return false
		return !compareShipInputs(base, 'HEAD').changed
	} catch (error) {
		console.warn(`Building all planned targets: ${error.message}`)
		return false
	}
}

if (require.main === module) {
	const unchanged = binariesUnchanged(
		process.env.GITHUB_EVENT_NAME,
		process.env.PUSH_BASE,
	)
	if (unchanged)
		console.log(
			'Shared changes leave desktop and bundled CLI inputs unchanged.',
		)
	appendFileSync(
		process.env.GITHUB_OUTPUT,
		`matrix=${JSON.stringify(binariesPlan(process.env.GITHUB_EVENT_NAME))}\nunchanged=${unchanged}\n`,
	)
}

module.exports = { binariesPlan, binariesUnchanged }
