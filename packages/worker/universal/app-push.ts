import { z } from 'zod'

/** What the Kody phone app reports about itself to receive notifications. */
export const appPushTokenSchema = z
	.string()
	.min(16)
	.max(4096)
	.regex(/^[A-Za-z0-9_:.-]+$/)

export const appPushRegistrationSchema = z.object({
	platform: z.enum(['ios', 'android']),
	/** Apple sends to development builds through a separate sandbox host. */
	environment: z.enum(['production', 'sandbox']),
	token: appPushTokenSchema,
	label: z.string().trim().min(1).max(120),
})

export type AppPushRegistration = z.infer<typeof appPushRegistrationSchema>
