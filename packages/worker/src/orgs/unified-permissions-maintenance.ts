import * as Sentry from '@sentry/cloudflare'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { z } from 'zod'
import {
	handleSecretMaintenanceRequest,
	MaintenanceClientError,
} from '#worker/maintenance-handler.ts'
import {
	readBackfillProgress,
	requestPermissionBackfill,
} from './unified-permission-backfill-ledger.ts'
import {
	activateVerifiedUnifiedPermissionCoverage,
	readUnifiedPermissionCoverage,
} from './unified-permission-coverage.ts'

const inputSchema = z
	.object({
		orgId: z.string().min(1).optional(),
		apply: z.boolean().optional(),
		verify: z.boolean().optional(),
		coverage: z
			.enum(['status', 'activate', 'activate_all_verified'])
			.optional(),
	})
	.strict()

async function maintenanceBearer(cookieSecret: string) {
	const encoder = new TextEncoder()
	const key = await crypto.subtle.importKey(
		'raw',
		encoder.encode(cookieSecret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign'],
	)
	const digest = await crypto.subtle.sign(
		'HMAC',
		key,
		encoder.encode('unified-permissions-maintenance-v1'),
	)
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, '0'),
	).join('')
}

export async function handleUnifiedPermissionsMaintenance(
	request: Request,
	env: Env,
) {
	return handleSecretMaintenanceRequest({
		request,
		secret: env.COOKIE_SECRET
			? await maintenanceBearer(env.COOKIE_SECRET)
			: undefined,
		notConfiguredMessage: 'Unified permissions maintenance is not configured.',
		captureUnexpectedError(error) {
			Sentry.captureMessage('Unified permissions maintenance failed', {
				level: 'error',
				extra: { cause: getErrorMessage(error) },
			})
		},
		async run() {
			const input = inputSchema.safeParse(
				await request.json().catch(() => {
					throw new MaintenanceClientError('Invalid unified permissions JSON.')
				}),
			)
			if (!input.success)
				throw new MaintenanceClientError('Invalid unified permissions request.')
			const { apply, verify, orgId, coverage } = input.data
			if (coverage) {
				if (apply || verify)
					throw new MaintenanceClientError(
						'Coverage commands cannot apply or verify grants.',
					)
				if (coverage === 'status')
					return readUnifiedPermissionCoverage({ db: env.APP_DB, orgId })
				if ((coverage === 'activate') !== Boolean(orgId))
					throw new MaintenanceClientError(
						'Activate one org by ID, or activate all verified without an ID.',
					)
				return activateVerifiedUnifiedPermissionCoverage({
					db: env.APP_DB,
					orgId,
				})
			}
			if (verify && (!orgId || apply))
				throw new MaintenanceClientError(
					'Verify requires one org and cannot apply grants.',
				)
			if (!orgId)
				throw new MaintenanceClientError(
					'Backfill requires one organization ID.',
				)
			if (apply) return requestPermissionBackfill(env, orgId)
			return { progress: await readBackfillProgress(env.APP_DB, orgId) }
		},
	})
}
