import { z } from 'zod'
export const application = z.object({
	name: z.string().trim().min(1).max(120),
	email: z.string().trim().max(254).email(),
	applicantType: z.enum(['Individual', 'Small team', 'Agency']),
	company: z.string().trim().max(180),
	note: z.string().trim().min(1).max(800),
})

export type PartnerApplication = z.infer<typeof application> & {
	id: number
	submittedAt: string
	approvedAt: string
}
