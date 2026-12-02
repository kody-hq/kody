const { appendFileSync } = require('node:fs')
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

if (require.main === module) {
	appendFileSync(
		process.env.GITHUB_OUTPUT,
		`matrix=${JSON.stringify(binariesPlan(process.env.GITHUB_EVENT_NAME))}\n`,
	)
}

module.exports = { binariesPlan }
