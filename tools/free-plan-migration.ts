import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { z } from 'zod'
import { isExecutedDirectly } from './node-runtime.ts'

const confirmation = 'migrate-paid-to-free'
const rowSchema = z.object({
	blocker: z.string().optional(),
	orgId: z.string().nullable(),
	customer: z.string().nullable(),
	subscription: z.string().nullable(),
	subscriptionRefundCents: z.number().int().nonnegative(),
	paidRefundCents: z.number().int().nonnegative(),
	houseMicroUsd: z.number().int().nonnegative(),
	ledgerEntries: z.number().int().nonnegative(),
	balanceMicroUsd: z.number().int(),
})
const pageSchema = z.object({
	execute: z.boolean(),
	next: z.string().min(1).nullable(),
	rows: z.array(rowSchema),
})
type Input = {
	phase: 'subscriptions' | 'wallets'
	after?: string
	execute: boolean
	confirm?: string
}
async function requestPage(input: Input): Promise<unknown> {
	const cli = fileURLToPath(
		new URL('../packages/cli/dist/bin.js', import.meta.url),
	)
	const { stdout } = await promisify(execFile)(process.execPath, [
		cli,
		'execute',
		'--org',
		'kody',
		'--json',
		'--code',
		`import { kody } from 'kody:runtime'
		export default (input) => kody.adminFreePlanMigration(input)`,
		'--params',
		JSON.stringify(input),
	])
	const reply = JSON.parse(stdout)
	if (reply.isError !== false) throw new Error('Admin capability failed.')
	return reply.structuredContent?.result
}

function zero() {
	return {
		subscriptions: 0,
		subscriptionRefundCents: 0,
		paidRefundCents: 0,
		houseMicroUsd: 0,
		ledgerEntries: 0,
		balanceMicroUsd: 0,
	}
}

async function* migrationPages(
	phase: Input['phase'],
	execute: boolean,
	read: (input: Input) => Promise<unknown>,
) {
	let after: string | undefined
	const cursors = new Set<string>()
	do {
		const page = pageSchema.parse(
			await read({
				phase,
				after,
				execute,
				...(execute ? { confirm: confirmation } : {}),
			}),
		)
		if (page.execute !== execute) throw new Error('Unexpected migration mode.')
		yield page.rows
		after = page.next ?? undefined
		if (after) {
			if (cursors.has(after)) throw new Error('Repeated migration cursor.')
			cursors.add(after)
		}
	} while (after)
}

export async function migrate(
	args: Array<string>,
	read: (input: Input) => Promise<unknown>,
) {
	const execute =
		args.length === 2 &&
		args[0] === '--execute' &&
		args[1] === `--confirm=${confirmation}`
	if (args.length && !execute)
		throw new Error('Invalid migration flags. Omit all flags for a dry run.')
	if (execute) {
		// A later page can block cancellation of an otherwise eligible first page.
		let blocked = 0
		for await (const rows of migrationPages('subscriptions', false, read)) {
			for (const row of rows) if (row.blocker) blocked++
		}
		if (blocked)
			throw new Error('Resolve subscription blockers before migration.')
	}
	const totals = zero()
	const blockers: Array<{ subscription: string | null; reason: string }> = []
	const customers = new Map<string, ReturnType<typeof zero>>()
	for (const phase of ['subscriptions', 'wallets'] as const) {
		for await (const rows of migrationPages(phase, execute, read)) {
			for (const row of rows) {
				if (row.blocker)
					blockers.push({ subscription: row.subscription, reason: row.blocker })
				if (!row.customer && !row.orgId)
					throw new Error('Missing migration owner.')
				const key = row.customer ?? `org:${row.orgId}`
				const customer = customers.get(key) ?? zero()
				customers.set(key, customer)
				for (const summary of [customer, totals]) {
					if (row.subscription) summary.subscriptions++
					summary.subscriptionRefundCents += row.subscriptionRefundCents
					summary.paidRefundCents += row.paidRefundCents
					summary.houseMicroUsd += row.houseMicroUsd
					summary.ledgerEntries += row.ledgerEntries
					summary.balanceMicroUsd += row.balanceMicroUsd
				}
			}
		}
	}
	return { execute, blockers, totals, customers: Object.fromEntries(customers) }
}

if (isExecutedDirectly(import.meta.url)) {
	try {
		const report = await migrate(process.argv.slice(2), requestPage)
		process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
	} catch {
		// CLI errors may include Stripe identifiers or partial customer reports.
		console.error(
			'Migration incomplete. Check flags, admin access and the private audit trail. Reconcile before retrying.',
		)
		process.exitCode = 1
	}
}
