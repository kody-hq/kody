import { expect, test } from 'vitest'
import { internetVisibleConfirmStep } from './package-settings-page.ts'

const credential = {
	kind: 'credential' as const,
	name: 'github',
	detail: 'api.github.com',
}

test('a private app that uses nothing as the owner needs no confirm step', () => {
	expect(
		internetVisibleConfirmStep({
			isInternetVisible: false,
			hasCommunityListing: false,
			anonymousVisitorExposure: { known: true, items: [] },
		}),
	).toBeNull()
	expect(
		internetVisibleConfirmStep({
			isInternetVisible: false,
			hasCommunityListing: false,
		}),
	).toBeNull()
})

test('a package listed on Community always gets the confirm step', () => {
	expect(
		internetVisibleConfirmStep({
			isInternetVisible: false,
			hasCommunityListing: true,
			anonymousVisitorExposure: { known: true, items: [] },
		}),
	).toEqual({ listedOnCommunity: true, exposure: null })
})

test('the confirm step lists what the app runs as', () => {
	expect(
		internetVisibleConfirmStep({
			isInternetVisible: false,
			hasCommunityListing: true,
			anonymousVisitorExposure: { known: true, items: [credential] },
		}),
	).toEqual({
		listedOnCommunity: true,
		exposure: { known: true, items: [credential] },
	})
})

test('a failed exposure check still asks for confirmation', () => {
	expect(
		internetVisibleConfirmStep({
			isInternetVisible: false,
			hasCommunityListing: false,
			anonymousVisitorExposure: { known: false },
		}),
	).toEqual({ listedOnCommunity: false, exposure: { known: false } })
})

test('turning internet-visible off needs no confirm step', () => {
	expect(
		internetVisibleConfirmStep({
			isInternetVisible: true,
			hasCommunityListing: true,
			anonymousVisitorExposure: { known: false },
		}),
	).toBeNull()
})
