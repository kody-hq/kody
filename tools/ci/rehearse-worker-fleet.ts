import { callCapability, mintCliToken } from '../preview-rehearsal/cli-token.ts'
import { openRehearsalSession } from '../preview-rehearsal/kody-session.ts'
import { rehearsalOrigins } from '../preview-rehearsal/rehearsal-env.ts'
import { runFleetCanaries } from './worker-fleet-canaries.ts'

const username = 'fleet-canary'
const email = 'fleet-canary@example.com'
const leaf = 'deployment-probe'

const [workerName, appUrl, expectedCommit] = process.argv.slice(2)
const password = process.env.FLEET_REHEARSAL_PASSWORD
if (
	!workerName ||
	!/^kody-branch-fleet-\d+-\d+$/.test(workerName) ||
	!appUrl ||
	!expectedCommit ||
	!password
) {
	throw new Error('A run-specific branch fleet preview is required.')
}
const url = new URL(appUrl)
const subdomain = url.hostname.match(/^[^.]+\.([a-z0-9-]+)\.workers\.dev$/)?.[1]
if (!subdomain) throw new Error('Expected a workers.dev preview URL.')
const origins = rehearsalOrigins(workerName, subdomain)
if (origins.app !== url.origin)
	throw new Error('Preview origin does not match the fleet name.')
const health = await fetch(new URL('/health?format=json', origins.app), {
	redirect: 'error',
	signal: AbortSignal.timeout(10_000),
})
const report = (await health.json()) as { commitSha?: string } | null
if (!health.ok || report?.commitSha !== expectedCommit) {
	throw new Error('Rehearsal origin does not serve the intended commit.')
}

const session = await openRehearsalSession(origins.app, {
	email,
	username,
	password,
})
try {
	const name = `@${username}/${leaf}`
	await callCapability(session, 'packageSave', {
		files: [
			{
				path: 'package.json',
				content: JSON.stringify({
					name,
					version: '1.0.0',
					exports: { '.': './probe.ts' },
					kody: { description: 'Isolated fleet deployment probe' },
				}),
			},
			{ path: 'probe.ts', content: 'export const probe = true' },
			{
				path: 'README.md',
				content:
					'# Fleet deployment probe\n\n## Intent\n\nVerify that a saved package can be imported in cloud execute.',
			},
			{
				path: 'AGENTS.md',
				content:
					'Import the saved package in cloud execute and check the exported probe is present.',
			},
		],
	})
	const executeToken = await mintCliToken(
		session,
		origins,
		'Fleet import canary',
		{ lifetime: 'short' },
		['org:execute', 'package:read', 'package:execute'],
	)
	const cliToken = await mintCliToken(
		session,
		origins,
		'Fleet scoped CLI canary',
		{ lifetime: 'short' },
		['integration:view'],
	)
	await runFleetCanaries({
		apiUrl: origins.api,
		executeToken,
		cliToken,
		packageImport: `kody:${name}`,
	})
} catch {
	throw new Error(
		'Isolated fleet canaries failed; production must not promote.',
	)
} finally {
	await session.close()
}
