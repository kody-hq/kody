import { expect, test } from 'vitest'
import { internetVisibleConfirmStep } from './package-settings-page.ts'

const credential = {
	kind: 'credential' as const,
	name: 'github',
	detail: 'api.github.com',
}

test('asks for confirmation before exposing a listing or possible owner access', () => {
	const unlisted = { isInternetVisible: false, hasCommunityListing: false }
	const listed = { ...unlisted, hasCommunityListing: true }
	const empty = { known: true, items: [] }
	const unknownExposure = { known: false } as const
	const exposure = { known: true, items: [credential] }
	expect(internetVisibleConfirmStep(unlisted)).toBeNull()
	expect(
		internetVisibleConfirmStep({
			...unlisted,
			anonymousVisitorExposure: empty,
		}),
	).toBeNull()
	expect(
		internetVisibleConfirmStep({ ...listed, anonymousVisitorExposure: empty }),
	).toEqual({ listedOnCommunity: true, exposure: null })
	expect(
		internetVisibleConfirmStep({
			...listed,
			anonymousVisitorExposure: exposure,
		}),
	).toEqual({
		listedOnCommunity: true,
		exposure: { known: true, items: [credential] },
	})
	expect(
		internetVisibleConfirmStep({
			...unlisted,
			anonymousVisitorExposure: unknownExposure,
		}),
	).toEqual({ listedOnCommunity: false, exposure: { known: false } })
	expect(
		internetVisibleConfirmStep({
			...listed,
			isInternetVisible: true,
			anonymousVisitorExposure: unknownExposure,
		}),
	).toBeNull()
})
