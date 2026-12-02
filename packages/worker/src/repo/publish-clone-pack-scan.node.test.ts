import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Inflate } from 'pako'
import { afterEach, expect, test } from 'vitest'
import { createUploadPackScanner } from './publish-clone-pack-scan.ts'

const dirs: Array<string> = []
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true })
})

function git(cwd: string, args: Array<string>, input?: string) {
	return execFileSync('git', args, {
		cwd,
		input,
		env: {
			...process.env,
			GIT_AUTHOR_NAME: 'test',
			GIT_AUTHOR_EMAIL: 'test@example.com',
			GIT_COMMITTER_NAME: 'test',
			GIT_COMMITTER_EMAIL: 'test@example.com',
		},
		maxBuffer: 64 * 1024 * 1024,
	})
}

function pktLine(payload: Uint8Array) {
	const length = (payload.byteLength + 4).toString(16).padStart(4, '0')
	const out = new Uint8Array(payload.byteLength + 4)
	out.set(new TextEncoder().encode(length), 0)
	out.set(payload, 4)
	return out
}

/** A depth-1 upload-pack response: NAK, then the pack on side band 1. */
function uploadPackResponse(pack: Uint8Array, bandSize: number) {
	const parts = [pktLine(new TextEncoder().encode('NAK\n'))]
	for (let offset = 0; offset < pack.byteLength; offset += bandSize) {
		const band = new Uint8Array(
			Math.min(bandSize, pack.byteLength - offset) + 1,
		)
		band[0] = 1
		band.set(pack.subarray(offset, offset + bandSize), 1)
		parts.push(pktLine(band))
	}
	parts.push(new TextEncoder().encode('0000'))
	return Buffer.concat(parts)
}

function createRepo() {
	const dir = mkdtempSync(join(tmpdir(), 'pack-scan-'))
	dirs.push(dir)
	git(dir, ['init', '-q'])
	mkdirSync(join(dir, 'public/renders'), { recursive: true })
	mkdirSync(join(dir, 'src'))
	const random = (bytes: number) =>
		Buffer.from(
			Array.from({ length: bytes }, (_, index) => (index * 7919) % 251),
		)
	writeFileSync(join(dir, 'src/app.ts'), 'export default {}\n')
	writeFileSync(join(dir, 'public/renders/clip.mp4'), random(300_000))
	writeFileSync(join(dir, 'public/poster.png'), random(90_000))
	git(dir, ['add', '-A'])
	git(dir, ['commit', '-qm', 'init'])
	const commit = git(dir, ['rev-parse', 'HEAD']).toString().trim()
	const pack = git(dir, ['pack-objects', '--stdout', '--revs'], `${commit}\n`)
	return { pack }
}

test('names tracked files by size while the clone streams in', () => {
	const { pack } = createRepo()
	const response = uploadPackResponse(pack, 999)
	const scanner = createUploadPackScanner({ Inflate })
	for (let offset = 0; offset < response.byteLength; offset += 4093) {
		scanner.push(response.subarray(offset, offset + 4093))
	}

	expect(scanner.responseBytes).toBe(response.byteLength)
	expect(scanner.largestFiles(2)).toEqual([
		{ path: 'public/renders/clip.mp4', bytes: 300_000 },
		{ path: 'public/poster.png', bytes: 90_000 },
	])
	expect(scanner.largestFiles(10).map((file) => file.path)).toContain(
		'src/app.ts',
	)
})
