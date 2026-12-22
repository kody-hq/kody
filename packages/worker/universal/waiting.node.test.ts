import { expect, test } from 'vitest'
import {
	buildWaitingItems,
	sortWaitingItems,
	type WaitingSignals,
} from './waiting.ts'

const quiet: WaitingSignals = {
	username: 'ada',
	emailVerified: true,
	onboardingDismissed: true,
	onboardingRemaining: [],
	mcpServers: [],
	integrationAuth: [],
	pausedEnablements: [],
	expiredSecrets: [],
	pendingEmailChange: null,
	errorRate: null,
	entitlementCaps: [],
	firstUseMissing: [],
}

test('a held publish waits on the owner with both commits and the approval page', () => {
	expect(buildWaitingItems(quiet, 'ada')).toEqual([])

	const items = buildWaitingItems(
		{
			...quiet,
			heldPublishes: [
				{
					id: 'pkg-site',
					name: '@acme/site',
					kodyId: 'site',
					servingCommit: 'aaaaaaa1111111',
					heldCommit: 'bbbbbbb2222222',
				},
			],
		},
		'acme',
	)

	expect(items).toEqual([
		{
			id: 'publish-held:pkg-site',
			kind: 'publish-held',
			title: '@acme/site has a publish held for approval',
			why: 'Commit bbbbbbb asks for more capabilities than the version you approved. Everyone stays on aaaaaaa until an owner approves it.',
			who: 'you',
			doLabel: 'Review and approve',
			href: '/@acme/site/approve-capabilities',
			severity: 'block',
		},
	])
})

test('waiting groups open merge requests into one item per package', () => {
	const items = buildWaitingItems(
		{
			...quiet,
			mergeRequests: [
				{
					id: 'pkg-site',
					name: '@acme/site',
					kodyId: 'site',
					count: 3,
				},
				{
					id: 'pkg-docs',
					name: '@acme/docs',
					kodyId: 'docs',
					count: 1,
				},
			],
		},
		'acme',
	)
	expect(
		items.filter((item) => item.kind === 'package-merge-requests'),
	).toEqual([
		{
			id: 'package-merge-requests:pkg-docs',
			kind: 'package-merge-requests',
			title: '@acme/docs has 1 open merge request',
			why: 'Review the proposed branch changes before they are merged into the default branch.',
			who: 'you',
			doLabel: 'Review merge requests',
			href: '/@acme/docs/merge-requests',
			severity: 'degraded',
		},
		{
			id: 'package-merge-requests:pkg-site',
			kind: 'package-merge-requests',
			title: '@acme/site has 3 open merge requests',
			why: 'Review the proposed branch changes before they are merged into the default branch.',
			who: 'you',
			doLabel: 'Review merge requests',
			href: '/@acme/site/merge-requests',
			severity: 'degraded',
		},
	])
})

test('an app with no one to run as waits on the owner with why its calls fail', () => {
	const items = buildWaitingItems(
		{
			...quiet,
			appsWithoutRunsAs: [
				{
					id: 'pkg-app',
					name: '@acme/app',
					message: 'An owner must publish it again.',
				},
			],
		},
		'acme',
	)
	expect(items).toEqual([
		{
			id: 'app-runs-as:pkg-app',
			kind: 'app-runs-as',
			title: '@acme/app has no one to run as',
			why: "Its app's server-side Kody calls that act as the publisher fail. An owner must publish it again.",
			who: 'you',
			doLabel: 'See who apps run as',
			href: expect.stringContaining('/package-apps#who-the-app-runs-as'),
			severity: 'block',
		},
	])
})

test('a denied app call waits on the owner with how to fix it', () => {
	const items = buildWaitingItems(
		{
			...quiet,
			appCallsDenied: [
				{
					id: 'pkg-app',
					name: '@acme/app',
					kodyId: 'app',
					callName: 'secretList',
				},
			],
		},
		'acme',
	)
	expect(items).toEqual([
		{
			id: 'app-call-denied:pkg-app:secretList',
			kind: 'app-call-denied',
			title: '@acme/app was denied secretList',
			why: 'The app acts for its publisher, and its access does not cover this call, or the publisher no longer has that access. Approve its access, or publish it again as the person the app should act as.',
			who: 'you',
			doLabel: 'Review access',
			href: '/@acme/app/approve-capabilities',
			severity: 'degraded',
		},
	])
})

test('setup steps on Waiting follow the onboarding checklist, not the alphabet', () => {
	const items = buildWaitingItems(
		{
			...quiet,
			onboardingDismissed: false,
			onboardingRemaining: ['connect-second-agent', 'connect-agent'],
		},
		'ada',
	)
	expect(sortWaitingItems(items).map((item) => item.title)).toEqual([
		'Connect your agent',
		'Connect a second agent',
	])
})
