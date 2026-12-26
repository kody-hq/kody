export type NxCacheEnv = {
	CACHE_BUCKET: R2Bucket
	CACHE_GRANT_RATE_LIMITER: RateLimit
	CACHE_ACCESS_TOKEN?: string
	CACHE_READ_TOKEN?: string
	BUILD_COMMIT?: string
}

export type NxCacheObject = {
	body: ReadableStream | ArrayBuffer
	size: number
}

export type NxCacheStore = {
	get(hash: string): Promise<NxCacheObject | null>
	putIfAbsent(
		hash: string,
		body: ReadableStream | ArrayBuffer,
		sha256?: string,
	): Promise<'created' | 'exists' | 'mismatch'>
}
