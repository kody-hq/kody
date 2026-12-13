import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { createEmailDestinationVerification } from '#worker/email/destination-verification.ts'
import { loadEmailDestinationAccount } from '#worker/email/destinations.ts'
import { requireVerifiedEmailAccountUser } from './require-verified-user.ts'
import {
	emailDestinationSchema,
	mapEmailDestinationError,
	toEmailDestination,
} from './email-destination-shared.ts'

export const emailDestinationAddCapability = defineDomainCapability(
	capabilityDomainNames.email,
	{
		name: 'emailDestinationAdd',
		contextRuns: 'allow',
		orgPermission: 'email:write',
		description:
			'Verify an extra allowed email destination; no delivery until the owner opens the link. Re-adding an unverified address resends. Account age: at least 24h; cap: 5 extras. Verification limits: 3 per 15 min, 10 per user per rolling 24h, 3 per recipient per rolling 24h across accounts. Blocks still save the address and report the limit and UTC retry time. Retry or use adminEmailDestinationVerify; choose another address at the recipient cap or contact support for early account access.',
		keywords: ['email', 'destination', 'add', 'verify', 'send'],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: z.object({
			email: z.string().min(1),
		}),
		outputSchema: z.object({
			destination: emailDestinationSchema,
			created: z.boolean(),
			message: z.string(),
		}),
		async handler(args, ctx) {
			const user = await requireVerifiedEmailAccountUser(ctx)
			const account = await loadEmailDestinationAccount({
				db: ctx.env.APP_DB,
				stableUserId: user.userId,
			})
			if (!account) {
				// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- the signed-in account resolved upstream, so a miss here is a server invariant
				throw new Error('Account was not found.')
			}
			try {
				const result = await createEmailDestinationVerification({
					env: ctx.env,
					userId: account.id,
					email: args.email,
					requestUrl: ctx.callerContext.baseUrl,
				})
				return {
					destination: toEmailDestination(result.destination),
					created: result.created,
					message: result.created
						? 'Verification email sent. The address cannot receive emailSend mail until it is verified.'
						: 'Verification email resent. The address cannot receive emailSend mail until it is verified.',
				}
			} catch (error) {
				mapEmailDestinationError(error)
			}
		},
	},
)
