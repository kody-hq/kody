export { PackageAppRateLimitBucket as PackageAppRateLimitBucketV2 } from './package-runtime/package-app-rate-limit.ts'

export default {
	fetch() {
		return new Response(null, { status: 404 })
	},
}
