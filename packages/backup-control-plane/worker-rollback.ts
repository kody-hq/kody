import {
	cloudflare,
	front,
	runtime,
	servingWorkers,
	versionPattern,
	planRollback,
	releasePrefix,
	type Release,
} from '@kody-internal/shared/dr-release.ts'
import type { BackupEnvironment } from './backup-types.ts'
import { verifyRestoreConfirmToken } from './restore-confirm-token.ts'

const encoder = new TextEncoder()

async function verificationKey(value?: string) {
	if (!value) return
	return crypto.subtle.importKey(
		'raw',
		encoder.encode(value),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['verify'],
	)
}

async function* ledgerEntries(env: BackupEnvironment) {
	const oldKey = await verificationKey(env.DR_LEDGER_KEY)
	const newKey = await verificationKey(env.DR_LEDGER_KEY_NEXT)
	if (!oldKey && !newKey)
		throw new Error('DR release verification key is missing.')
	const { objects } = await env.BACKUP_BUCKET.list({
		prefix: releasePrefix,
		limit: 32,
	})
	for (const { key } of objects) {
		const object = await env.BACKUP_BUCKET.get(key)
		const envelope = await object
			?.json<{
				payload: string
				signature: string
			}>()
			.catch((error: unknown) => {
				if (error instanceof SyntaxError) return null
				throw error
			})
		if (
			typeof envelope?.payload !== 'string' ||
			typeof envelope.signature !== 'string' ||
			!/^[a-f0-9]{64}$/.test(envelope.signature)
		) {
			yield { key, match: 'neither' as const }
			continue
		}
		const signature = Uint8Array.from(
			envelope.signature.match(/../g)!,
			(byte) => parseInt(byte, 16),
		)
		const data = encoder.encode(key + '\n' + envelope.payload)
		const oldMatch =
			oldKey && (await crypto.subtle.verify('HMAC', oldKey, signature, data))
		const newMatch =
			newKey && (await crypto.subtle.verify('HMAC', newKey, signature, data))
		const match = oldMatch
			? newMatch
				? 'both'
				: 'old'
			: newMatch
				? 'new'
				: 'neither'
		yield { key, match, payload: envelope.payload } as const
	}
}

export async function ledgerStatus(env: BackupEnvironment) {
	const counts = { old: 0, new: 0, both: 0, neither: 0 }
	const records = []
	for await (const { key, match } of ledgerEntries(env)) {
		counts[match]++
		records.push({ key, match })
	}
	return {
		configured: {
			old: Boolean(env.DR_LEDGER_KEY),
			new: Boolean(env.DR_LEDGER_KEY_NEXT),
		},
		counts,
		records,
	}
}

async function readRecords(env: BackupEnvironment) {
	const records: Array<Release> = []
	let pendingRun: string | undefined
	for await (const entry of ledgerEntries(env)) {
		if (entry.match === 'neither')
			throw new Error('Invalid DR release signature.')
		const { account, phase, release, commit, run } = JSON.parse(
			entry.payload,
		) as {
			account: string
			phase: string
			release: Release
			commit: string
			run: string
		}
		if (account !== env.SOURCE_ACCOUNT_ID)
			throw new Error('DR release account mismatch.')
		if (phase === 'begin') {
			if (!run || pendingRun !== run || records.at(-1)?.commit !== commit) break
			pendingRun = undefined
			continue
		}
		if (
			phase !== 'record' ||
			!run ||
			pendingRun ||
			release.commit !== commit ||
			!release.schema ||
			!release.secrets ||
			servingWorkers.some(
				(name) =>
					!versionPattern.test(release.versions[name]) ||
					!release.migrations[name],
			)
		)
			throw new Error('Incomplete DR release record.')
		records.push(release)
		pendingRun = run
	}
	if (pendingRun) records.pop()
	if (records.length < 2)
		throw new Error('Need two verified releases without an unfinished deploy.')
	return records
}

function client(env: BackupEnvironment) {
	return cloudflare(env.SOURCE_ACCOUNT_ID, env.DR_WORKER_TOKEN ?? '')
}

export async function prepareRollback(env: BackupEnvironment) {
	const api = client(env)
	if (!env.PACKAGE_APP_ZONE_ID) throw new Error('Missing package-app zone.')
	const records = await readRecords(env)
	const routes = await api.request<Array<{ pattern: string; script: string }>>(
		'/zones/' + env.PACKAGE_APP_ZONE_ID + '/workers/routes',
	)
	const owners = routes.filter((route) => route.pattern === '*.kody.run/*')
	const owner = owners[0]?.script
	if (owners.length !== 1 || (owner !== front && owner !== runtime))
		throw new Error('Cannot establish serving package-app wildcard owner.')
	const live = await api.versions()
	const plan = planRollback(records, live, owner === front)
	const tags = await api.migrations()
	await Promise.all(
		servingWorkers.map(async (name) => {
			if (tags[name] !== plan.target.migrations[name])
				throw new Error('Durable Object lifecycle changed on ' + name)
			const id = plan.target.versions[name]
			const version = await api.request<{
				id: string
				resources?: {
					bindings?: Array<{ name: string; type: string; text?: string }>
				}
			}>(api.workerPath(name) + '/versions/' + id)
			if (version.id !== id)
				throw new Error('Unavailable target version for ' + name)
			if (
				name === 'kody-production' &&
				id !== live[name] &&
				!version.resources?.bindings?.some(
					(binding) =>
						binding.type === 'plain_text' &&
						binding.name === 'APP_BROWSER_VISITS' &&
						binding.text === '1',
				)
			)
				throw new Error('Cannot verify browser visits on the target origin.')
		}),
	)
	return plan
}

export async function executeRollback(
	env: BackupEnvironment,
	form: URLSearchParams,
) {
	if (form.get('confirm') !== 'rollback')
		throw new Error('Explicit rollback confirmation required.')
	const plan = await prepareRollback(env)
	await verifyRestoreConfirmToken(env, {
		day: 'workers:' + JSON.stringify(plan),
		expiresAt: form.get('expiresAt') ?? '',
		token: form.get('token') ?? '',
	})
	const api = client(env)
	const completed: Array<string> = []
	for (const name of plan.remaining) {
		try {
			if ((await api.version(name)) !== plan.live[name])
				throw new Error('Fleet changed.')
			const id = plan.target.versions[name]
			await api.request(api.workerPath(name) + '/deployments', {
				strategy: 'percentage',
				versions: [{ version_id: id, percentage: 100 }],
				annotations: { 'workers/message': 'DR rollback ' + plan.target.commit },
			})
			if ((await api.version(name)) !== id)
				throw new Error('Deployment was not verified.')
			completed.push(name)
		} catch {
			throw new Error(
				'Stopped at ' +
					name +
					'. Verified changes: ' +
					(completed.join(', ') || 'none') +
					'. Reopen Review Worker rollback to verify live versions and confirm the remaining steps.',
			)
		}
	}
	return completed
}
