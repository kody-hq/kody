/** https://developers.cloudflare.com/artifacts/platform/limits/ */
export const artifactsLimits = {
	pushBytes: 64 * 1024 * 1024,
	pushObjects: 50_000,
	fileBytes: 32 * 1024 * 1024,
} as const
