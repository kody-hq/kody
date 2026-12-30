import { z } from 'zod'
export const application = z.object({
	name: z.string().trim().min(1).max(120),
	email: z.string().trim().max(254).email(),
	applicantType: z.enum(['Individual', 'Small team', 'Agency']),
	company: z.string().trim().max(180),
	clients: z.string().trim().min(1).max(800),
	built: z.string().trim().min(1).max(800),
})

export type PartnerApplication = Omit<
	z.infer<typeof application>,
	'clients'
> & {
	clients: string | null
	id: number
	submittedAt: string
	acceptedAt: string | null
}
