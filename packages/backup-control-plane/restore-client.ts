import { signedRestoreHeaders } from '@kody-internal/shared/dr-restore-signature.ts'
import type { BackupEnvironment } from './backup-types.ts'
import { BackupError } from './backup-policy.ts'

export function restoreEndpoint(env: BackupEnvironment) {
	const origin = env.RESTORE_WORKER_ORIGIN
	if (
		!origin ||
		!/^https:\/\/kody-production-restore\.[a-z0-9-]+\.workers\.dev$/.test(
			origin,
		) ||
		!env.RESTORE_SIGNING_KEY ||
		env.RESTORE_SIGNING_KEY.length < 32
	)
		throw new BackupError(
			'restore-worker-missing',
			'Configure the restore-only Worker and signing key before restoring data.',
		)
	return { origin, secret: env.RESTORE_SIGNING_KEY }
}
export async function restoreRequest(
	env: BackupEnvironment,
	path: '/stores' | '/mailbox',
	input: unknown,
	fetcher: typeof fetch = fetch,
) {
	const { origin, secret } = restoreEndpoint(env)
	const url = origin + path
	const body = JSON.stringify(input)
	return fetcher(url, {
		method: 'POST',
		redirect: 'error',
		body,
		headers: await signedRestoreHeaders(secret, url, body),
	})
}
