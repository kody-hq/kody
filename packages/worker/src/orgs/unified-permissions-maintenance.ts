import * as Sentry from '@sentry/cloudflare'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { z } from 'zod'
import {
	handleSecretMaintenanceRequest,
	MaintenanceClientError,
} from '#worker/maintenance-handler.ts'
import {
	backfillUnifiedPermissions,
	verifyUnifiedPermissions,
} from './unified-permissions-backfill.ts'

const inputSchema = z
	.object({
		orgId: z.string().min(1).optional(),
		cursor: z
			.object({ orgId: z.string().min(1), afterGrant: z.string().nullable() })
			.optional(),
		apply: z.boolean().optional(),
		verify: z.boolean().optional(),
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
			const { apply, verify, orgId, cursor } = input.data
			if (verify) {
				if (!orgId || apply || cursor)
					throw new MaintenanceClientError(
						'Verify requires one org and cannot apply grants.',
					)
				return verifyUnifiedPermissions({ env, orgId })
			}
			return backfillUnifiedPermissions({
				env,
				orgId,
				cursor,
				mode: apply ? 'apply' : 'dry_run',
			})
		},
	})
}
