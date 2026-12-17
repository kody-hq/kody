import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'
import { createMemoryS3, encode } from './exporter.test-support.ts'

test('the memory S3 client rejects incorrect streaming metadata before writing', async () => {
	const { client, objects } = createMemoryS3()
	const bytes = encode('界')
	const body = () => new Blob([bytes]).stream()
	const sha256 = createHash('sha256').update(bytes).digest('hex')
	await expect(client.putStream('part', body, 1, sha256, {})).rejects.toThrow(
		'Streamed length mismatch',
	)
	await expect(
		client.putStream('part', body, bytes.length, '0'.repeat(64), {}),
	).rejects.toThrow('Streamed SHA-256 mismatch')
	expect(objects.has('part')).toBe(false)
})
