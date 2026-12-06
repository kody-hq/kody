import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { migrationRollbackSafetyError } from '../check-migration-rollback-safety.ts'

const git = promisify(execFile)

export function fleetMigrationError(file: string, change: string, sql: string) {
	if (change !== 'A') return `Already-shipped migration changed: ${file}.`
	if (/^\s*--\s*rollback-safety:\s*contract\b/m.test(sql)) {
		return `Contract migrations require a separate rollout: ${file}.`
	}
	return migrationRollbackSafetyError(file, sql)
}

export async function verifyFleetMigrationWindow(
	liveCommit: string,
	target: string,
) {
	if (![liveCommit, target].every((ref) => /^[0-9a-f]{40}$/.test(ref))) {
		throw new Error(
			'Both live and staged commits are required to check schema compatibility.',
		)
	}
	await git('git', ['merge-base', '--is-ancestor', liveCommit, target])
	const { stdout } = await git('git', [
		'diff',
		'--no-renames',
		'--name-status',
		'-z',
		liveCommit,
		target,
		'--',
		'packages/worker/migrations',
		'packages/worker/audit-migrations',
	])
	const fields = stdout.split('\0')
	for (let i = 0; i + 1 < fields.length; i += 2) {
		const change = fields[i]
		const file = fields[i + 1]
		if (!change || !file?.endsWith('.sql')) continue
		const sql =
			change === 'A'
				? (await git('git', ['show', `${target}:${file}`])).stdout
				: ''
		const error = fleetMigrationError(file, change, sql)
		if (error) throw new Error(error)
	}
}
