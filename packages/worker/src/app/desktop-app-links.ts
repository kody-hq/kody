import { jsonResponse } from '#worker/json-response.ts'

import {
	appLinkComponents,
	browserOnly,
	inApp,
} from '../../../desktop/app-link-routes.mjs'

// Community listings use the browser session on Mac. Keep the existing
// Community handoff on iOS.
const mobileComponents = [
	...appLinkComponents,
	browserOnly('/community/*/raw/*', 'Raw file'),
	browserOnly('/community/*/assets/*', 'Package asset'),
	browserOnly('/community/*/icon/*', 'Image'),
	browserOnly('/community/*/og.png', 'Image'),
	inApp('/community', 'Community listings'),
	inApp('/community/*', 'Community listing pages'),
]

export function buildAppleAppSiteAssociation() {
	return {
		applinks: {
			details: [
				{
					appIDs: ['7A84LHNSXV.codes.kody.desktop'],
					components: appLinkComponents,
				},
				{
					appIDs: ['7A84LHNSXV.codes.kody.mobile.beta'],
					components: mobileComponents,
				},
			],
		},
	}
}

export function createAppleAppSiteAssociationHandler() {
	return async () =>
		jsonResponse(buildAppleAppSiteAssociation(), {
			headers: {
				'Content-Type': 'application/json',
				'Cache-Control': 'public, max-age=3600',
			},
		})
}
