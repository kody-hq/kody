import { expect, test, vi } from 'vitest'
import {
	CommunityInstallInProgressError,
	CommunityInstallLostEnvelopeError,
	resolveCommunityInstallResult,
} from './community-install-result.ts'

import { unwrapCommunityInstallHandlerResult } from './server/community-install-server-result.ts'

const successPayload = {
	ok: true as const,
	status: 'installed' as const,
	packageId: 'pkg-1',
	targetName: '@nstudio/tanstack-github-dashboard',
	agentPrompt: 'Review then publish.',
	alreadyInstalled: false,
}

test('a successful install travels from the HTTP wrapper to the UI without a fork lookup', async () => {
	const result = unwrapCommunityInstallHandlerResult({
		status: 200,
		data: successPayload,
	})
	const loadForkState = vi.fn()
	await expect(
		resolveCommunityInstallResult({ result, loadForkState }),
	).resolves.toEqual({
		status: 'installed',
		targetName: '@nstudio/tanstack-github-dashboard',
		packageId: 'pkg-1',
		agentPrompt: 'Review then publish.',
		alreadyInstalled: false,
		failedChecks: [],
	})
	expect(loadForkState).not.toHaveBeenCalled()
})

test('unwrapCommunityInstallHandlerResult refuses an empty or already-unwrapped payload', () => {
	expect(() =>
		unwrapCommunityInstallHandlerResult(successPayload as never),
	).toThrow(/empty response/)
	expect(() => unwrapCommunityInstallHandlerResult(undefined)).toThrow(
		/empty response/,
	)
	expect(() =>
		unwrapCommunityInstallHandlerResult({
			data: undefined as never,
			status: 200,
		}),
	).toThrow(/empty response/)
})

test('resolveCommunityInstallResult reconciles a lost Start envelope via live fork state', async () => {
	const loadForkState = vi.fn(async () => ({
		state: 'installed' as const,
		targetName: '@nstudio/tanstack-github-dashboard',
		href: '/@nstudio/tanstack-github-dashboard',
	}))
	const outcome = await resolveCommunityInstallResult({
		result: undefined,
		loadForkState,
	})
	expect(loadForkState).toHaveBeenCalledOnce()
	expect(outcome).toMatchObject({
		status: 'installed',
		targetName: '@nstudio/tanstack-github-dashboard',
		packageId: null,
		failedChecks: [],
		alreadyInstalled: false,
	})
	expect(outcome.agentPrompt).toContain('@nstudio/tanstack-github-dashboard')
})

test('resolveCommunityInstallResult waits while live fork is still in progress', async () => {
	const loadForkState = vi
		.fn()
		.mockResolvedValueOnce({
			state: 'in_progress' as const,
			startedAt: '2026-11-06T21:15:00.000Z',
		})
		.mockResolvedValueOnce({
			state: 'adaptation_required' as const,
			targetName: '@nstudio/tanstack-github-dashboard',
			href: '/@nstudio/tanstack-github-dashboard',
		})
	const waitMs = vi.fn(async () => {})
	const outcome = await resolveCommunityInstallResult({
		result: undefined,
		loadForkState,
		waitMs,
		inProgressPollMs: 1,
		maxInProgressPolls: 3,
	})
	expect(waitMs).toHaveBeenCalledWith(1)
	expect(loadForkState).toHaveBeenCalledTimes(2)
	expect(outcome.status).toBe('adaptation_required')
	expect(outcome.targetName).toBe('@nstudio/tanstack-github-dashboard')
})

test('resolveCommunityInstallResult keeps in_progress as non-failure (no retry)', async () => {
	const loadForkState = vi.fn(async () => ({
		state: 'in_progress' as const,
		startedAt: '2026-11-06T21:15:00.000Z',
	}))
	const waitMs = vi.fn(async () => {})
	await expect(
		resolveCommunityInstallResult({
			result: undefined,
			loadForkState,
			waitMs,
			inProgressPollMs: 1,
			maxInProgressPolls: 2,
		}),
	).rejects.toBeInstanceOf(CommunityInstallInProgressError)
	expect(loadForkState).toHaveBeenCalledTimes(3)
})

test('resolveCommunityInstallResult keeps explicit server failures', async () => {
	const failure = { ok: false as const, error: 'Catalog entry not found.' }
	expect(() =>
		unwrapCommunityInstallHandlerResult({ status: 404, data: failure }),
	).toThrow(failure.error)
	const loadForkState = vi.fn()
	await expect(
		resolveCommunityInstallResult({
			result: failure,
			loadForkState,
		}),
	).rejects.toThrow('Catalog entry not found.')
	expect(loadForkState).not.toHaveBeenCalled()
})

test('resolveCommunityInstallResult signals a lost envelope when the fork never appears', async () => {
	await expect(
		resolveCommunityInstallResult({
			result: undefined,
			loadForkState: async () => ({ state: 'none' }),
		}),
	).rejects.toBeInstanceOf(CommunityInstallLostEnvelopeError)
})

test('resolveCommunityInstallResult treats a failed initial live-state read as lost envelope', async () => {
	await expect(
		resolveCommunityInstallResult({
			result: undefined,
			loadForkState: async () => {
				throw new Error('network down')
			},
		}),
	).rejects.toBeInstanceOf(CommunityInstallLostEnvelopeError)
})

test('resolveCommunityInstallResult keeps in_progress when a later poll fails', async () => {
	const loadForkState = vi
		.fn()
		.mockResolvedValueOnce({
			state: 'in_progress' as const,
			startedAt: '2026-11-06T21:15:00.000Z',
		})
		.mockRejectedValueOnce(new Error('transient'))
	const waitMs = vi.fn(async () => {})
	await expect(
		resolveCommunityInstallResult({
			result: undefined,
			loadForkState,
			waitMs,
			inProgressPollMs: 1,
			maxInProgressPolls: 2,
		}),
	).rejects.toBeInstanceOf(CommunityInstallInProgressError)
	expect(loadForkState).toHaveBeenCalledTimes(2)
})
