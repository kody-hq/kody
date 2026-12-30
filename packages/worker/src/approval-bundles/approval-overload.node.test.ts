import { setup } from './approval-bundles.test-support.ts'
import { expect, test, vi } from 'vitest'
import * as publishActions from '#app/account-package-approval-requests.ts'
import * as enablements from '#worker/enablements/service.ts'
import * as decisions from './repo.ts'
import * as credentials from '#worker/credentials/credential-approval.ts'
import { createApprovalBundle } from './service.ts'

function overloaded() {
	return new Error(
		'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.',
	)
}

async function pendingPicks() {
	const t = await setup()
	await t.proposeDailyChat()
	const created = await createApprovalBundle({
		viewer: t.viewerFor('bea'),
		filter: { types: ['credential-picks'] },
	})
	const input = {
		bundleId: created.bundle.id,
		items: created.items.map((item) => ({
			item: item.key,
			fingerprint: item.fingerprint!,
		})),
	}
	return { t, input }
}

test('Approve all backs off on an overloaded routing read and shares the bundle and decisions', async () => {
	const { t, input } = await pendingPicks()
	const routing = vi
		.spyOn(decisions, 'approvalPackageIds')
		.mockRejectedValueOnce(overloaded())
	const bundle = vi.spyOn(decisions, 'getApprovalBundleForPerson')
	const history = vi.spyOn(decisions, 'listApprovalBundleDecisions')
	input.items.push({ item: 'publish:gone', fingerprint: 'unused' })
	const { events, results } = await t.approveAll(input)
	expect(routing).toHaveBeenCalledTimes(2)
	expect(bundle).toHaveBeenCalledTimes(1)
	expect(history).toHaveBeenCalledTimes(1)
	expect(events.map((e) => e.phase)).toEqual([
		'approving',
		'done',
		'approving',
		'done',
	])
	expect(results[0]?.result.ok).toBe(true)
})

test('Approve all reconciles lost claim and mapping responses without a second write', async () => {
	const { t, input } = await pendingPicks()
	const claim = decisions.claimApprovalBundleDecision
	vi.spyOn(decisions, 'claimApprovalBundleDecision').mockImplementationOnce(
		async (...args) => {
			expect(await claim(...args)).toBe(true)
			throw overloaded()
		},
	)
	const approve = credentials.approveCredentialProposal
	const writes = vi
		.spyOn(credentials, 'approveCredentialProposal')
		.mockImplementationOnce(async (args) => {
			expect((await approve(args)).status).toBe('approved')
			throw overloaded()
		})
	const { results } = await t.approveAll(input)
	expect(results[0]?.result).toMatchObject({
		ok: true,
		item: { status: 'approved' },
	})
	expect(writes).toHaveBeenCalledTimes(1)
	expect(
		(await t.bundleAudits()).filter(
			(e) => e.action === 'approval.bundle.approve',
		),
	).toHaveLength(1)
})

test('a lost mapping batch response still runs post-commit setup exactly once', async () => {
	const { t, input } = await pendingPicks()
	const commit = enablements.runNewEnablementPlans
	const batches = vi
		.spyOn(enablements, 'runNewEnablementPlans')
		.mockImplementationOnce(async (args) => {
			await commit(args)
			throw overloaded()
		})
	const arm = vi.spyOn(enablements, 'armCronJobsForCallerEnablementIds')
	const { results } = await t.approveAll(input)
	expect(results[0]?.result.ok).toBe(true)
	expect(batches).toHaveBeenCalledTimes(1)
	expect(arm).toHaveBeenCalledTimes(1)
})

test('an overloaded release retries only cleanup and leaves the item available immediately', async () => {
	const { t, input } = await pendingPicks()
	const release = vi
		.spyOn(decisions, 'releaseApprovalBundleDecision')
		.mockRejectedValueOnce(overloaded())
	const write = vi
		.spyOn(credentials, 'approveCredentialProposal')
		.mockRejectedValueOnce(new Error('refused'))
	await expect(
		t.decide({
			...input.items[0]!,
			bundleId: input.bundleId,
			action: 'approve',
		}),
	).rejects.toThrow('refused')
	expect(release).toHaveBeenCalledTimes(2)
	expect(write).toHaveBeenCalledTimes(1)
	expect((await t.approveAll(input)).results[0]?.result.ok).toBe(true)
})

test('persistent overload stops the batch before claims and reports every remaining approval', async () => {
	const { t, input } = await pendingPicks()
	input.items.push({ item: 'publish:gone', fingerprint: 'unused' })
	const routing = vi
		.spyOn(decisions, 'approvalPackageIds')
		.mockRejectedValue(overloaded())
	const claim = vi.spyOn(decisions, 'claimApprovalBundleDecision')
	vi.useFakeTimers({ toFake: ['setTimeout'] })
	try {
		const run = t.approveAll(input)
		await vi.runAllTimersAsync()
		const { results } = await run
		expect(routing).toHaveBeenCalledTimes(5)
		expect(claim).not.toHaveBeenCalled()
		expect(results).toHaveLength(2)
		for (const { result } of results)
			expect(result).toMatchObject({
				ok: false,
				error: expect.stringContaining('temporarily overloaded'),
			})
	} finally {
		vi.useRealTimers()
		routing.mockRestore()
	}
})

test('an overloaded publish pauses remaining lanes without replaying the action', async () => {
	const t = await setup()
	const created = await createApprovalBundle({
		viewer: t.viewerFor('bea'),
		items: [{ type: 'publish', requestId: (await t.pausePublish()).id }],
	})
	const publish = vi
		.spyOn(publishActions, 'approveCredentialNeedsRequest')
		.mockRejectedValueOnce(overloaded())
	const { results, events } = await t.approveAll({
		bundleId: created.bundle.id,
		items: [
			{
				item: created.items[0]!.key,
				fingerprint: created.items[0]!.fingerprint!,
			},
			...['a', 'b', 'c'].map((id) => ({
				item: 'publish:' + id,
				fingerprint: 'unused',
			})),
		],
	})
	expect(publish).toHaveBeenCalledTimes(1)
	expect(
		results.filter(
			({ result }) =>
				!result.ok && result.error.includes('temporarily overloaded'),
		),
	).toHaveLength(1)
	expect(events.slice(-4).map((event) => event.phase)).toEqual([
		'approving',
		'done',
		'approving',
		'done',
	])
})
