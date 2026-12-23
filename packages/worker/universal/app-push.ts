import { z } from 'zod'

/** Kody and Kody Beta, which install side by side. */
export const mobileAppIds = [
	'codes.kody.mobile',
	'codes.kody.mobile.beta',
] as const

/** What the Kody phone app reports about itself to receive notifications. */
export const appPushTokenSchema = z
	.string()
	.min(16)
	.max(4096)
	.regex(/^[A-Za-z0-9_:.-]+$/)

export const appPushRegistrationSchema = z.object({
	/** Apple delivers to one app by name. */
	app: z.enum(mobileAppIds),
	platform: z.enum(['ios', 'android']),
	/** Apple sends to development builds through a separate sandbox host. */
	environment: z.enum(['production', 'sandbox']),
	token: appPushTokenSchema,
	label: z.string().trim().min(1).max(120),
})

export type AppPushRegistration = z.infer<typeof appPushRegistrationSchema>
