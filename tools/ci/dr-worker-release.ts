import { createHash, createHmac } from 'node:crypto'
import { AwsClient } from 'aws4fetch'
import { readFileSync, readdirSync } from 'node:fs'
import { defaultKnownMigrationDirectories } from '../check-migrations.ts'
import {
	cloudflare,
	front,
	runtime,
	releasePrefix,
	type Release,
} from '../../packages/shared/src/dr-release.ts'
import { readProductionState } from './reconcile-inputs.ts'
import { packageAppServingSecrets } from './package-app-release.ts'
import {
	latestProductTuple,
	readLedgerTuple,
} from './production-worker-ledger.ts'
import { isExecutedDirectly } from '../node-runtime.ts'

function required(name: string) {
	const value = process.env[name]
	if (!value) throw new Error('Missing ' + name)
	return value
}

// Only accept simple new tables and non-unique indexes automatically.
// Unknown SQL is a barrier, including triggers, DML and table rebuilds.
export function additiveMigration(sql: string) {
	const statements = sql
		.split(';')
		.map((part) => part.trim())
		.filter(Boolean)
	return (
		statements.length > 0 &&
		statements.every((statement) =>
			/^CREATE\s+(?:TABLE\s+\w+|INDEX\s+\w+\s+ON\s+\w+)\s*\([\w\s,]+\)$/i.test(
				statement,
			),
		)
	)
}

function schemaFingerprint() {
	const hash = createHash('sha256')
	for (const directory of defaultKnownMigrationDirectories) {
		for (const file of readdirSync(directory).sort()) {
			if (!file.endsWith('.sql')) continue
			const sql = readFileSync(directory + '/' + file, 'utf8')
			if (!additiveMigration(sql))
				hash.update(JSON.stringify([directory, file, sql]))
		}
	}
	return hash.digest('hex')
}

async function record() {
	const phase = process.argv[2]
	const account = required('CLOUDFLARE_ACCOUNT_ID')
	const api = cloudflare(account, required('CLOUDFLARE_API_TOKEN'))
	if (phase === 'probe') {
		const oldFront = await api.version(front)
		const currentRuntime = await api.version(runtime)
		const response = await fetch('https://dr-probe.kody.run/__runtime/health', {
			headers: { 'x-kody-probe-runtime': '1' },
			redirect: 'error',
			signal: AbortSignal.timeout(15000),
		})
		const health = (await response.json()) as {
			version?: string
			runtimeVersion?: string
		}
		if (
			!response.ok ||
			response.headers.get('x-kody-serving-worker') !== 'front' ||
			health.version !== oldFront ||
			health.runtimeVersion !== currentRuntime ||
			oldFront !== (await api.version(front)) ||
			currentRuntime !== (await api.version(runtime))
		)
			throw new Error('Front to runtime probe could not attest this pair.')
		console.log('pair=' + oldFront + ':' + currentRuntime)
		return
	}
	const signingKey = required('DR_LEDGER_KEY')
	const commit = required('DEPLOY_COMMIT_SHA')
	let release: Release | undefined
	if (phase === 'record') {
		const versions = await api.versions()
		const tuple = process.env.RELEASE_VERSIONS
			? readLedgerTuple(JSON.parse(process.env.RELEASE_VERSIONS))
			: latestProductTuple()
		if (
			versions['kody-production'] !== tuple.origin ||
			versions[runtime] !== tuple.runtime ||
			versions['kody-platform'] !== tuple.platform
		)
			throw new Error(
				'Live versions differ from the verified production tuple.',
			)
		const [verifiedFront, verifiedRuntime] =
			process.env.DR_PAIR?.split(':') ?? []
		// Secret sync advances its encrypted state only when the inputs change.
		const states = [
			'kody-production',
			runtime,
			'kody-platform',
			'kody-jobs',
		].map((name) => readProductionState('secrets-' + name).parent)
		if (states.slice(0, 3).some((value) => !value))
			throw new Error('Missing production secret sync state.')
		const secrets = createHmac('sha256', signingKey)
			.update(JSON.stringify([states, packageAppServingSecrets(process.env)]))
			.digest('hex')
		release = {
			commit,
			versions,
			migrations: await api.migrations(),
			schema: schemaFingerprint(),
			secrets,
			verifiedPreviousFront:
				verifiedRuntime === versions[runtime] ? verifiedFront : undefined,
		}
	} else if (phase !== 'begin') throw new Error('Unknown release phase.')
	const key =
		releasePrefix +
		String(9999999999999 - Date.now()).padStart(13, '0') +
		'-' +
		required('GITHUB_RUN_ID') +
		'.json'
	const run = required('GITHUB_RUN_ID') + ':' + required('GITHUB_RUN_ATTEMPT')
	const payload = JSON.stringify({ account, commit, run, phase, release })
	const signature = createHmac('sha256', signingKey)
		.update(key + '\n' + payload)
		.digest('hex')
	await writeLedgerObject(key, JSON.stringify({ payload, signature }))
}

export async function writeLedgerObject(key: string, body: string) {
	const account = required('DR_BACKUP_ACCOUNT_ID')
	if (!/^[a-f0-9]{32}$/.test(account))
		throw new Error('Invalid DR backup account ID')
	const client = new AwsClient({
		service: 's3',
		region: 'auto',
		retries: 2,
		accessKeyId: required('DR_LEDGER_ACCESS_KEY_ID'),
		secretAccessKey: required('DR_LEDGER_SECRET_ACCESS_KEY'),
	})
	const response = await client.fetch(
		`https://${account}.r2.cloudflarestorage.com/kody-production-backups/${key}`,
		{
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body,
			redirect: 'error',
			signal: AbortSignal.timeout(30000),
		},
	)
	if (!response.ok)
		throw new Error('DR ledger upload failed (HTTP ' + response.status + ')')
}

if (isExecutedDirectly(import.meta.url)) await record()
