import { expect, test } from 'vitest'
import {
	isOriginWorkerConfigPath,
	omitConfigFlag,
	omitNameFlag,
	readConfigFlag,
	readNameFlag,
} from './origin-worker-config.ts'

test.each([
	[undefined, true],
	['packages/worker/wrangler.jsonc', true],
	['packages/worker/wrangler-production.generated.json', true],
	['packages/worker/wrangler-preview.generated.json', true],
	['packages/platform-worker/wrangler-production.generated.json', false],
	['packages/runtime-worker/wrangler-production.generated.json', false],
	['packages/jobs-worker/wrangler.jsonc', false],
	['packages/highlight-worker/wrangler.jsonc', false],
	['packages/mock-servers/cloudflare/wrangler.jsonc', false],
] as const)('checks origin configuration at %s', (file, expected) => {
	expect(isOriginWorkerConfigPath(file)).toBe(expected)
})

test('reads and strips --config flags', () => {
	expect(
		readConfigFlag([
			'--config',
			'packages/worker/wrangler-production.generated.json',
			'--var',
			'APP_COMMIT_SHA:abc',
		]),
	).toBe('packages/worker/wrangler-production.generated.json')
	expect(
		omitConfigFlag([
			'--config',
			'packages/worker/wrangler-production.generated.json',
			'--var',
			'APP_COMMIT_SHA:abc',
		]),
	).toEqual(['--var', 'APP_COMMIT_SHA:abc'])
	expect(
		omitConfigFlag([
			'--config=packages/worker/wrangler.jsonc',
			'--upload-source-maps',
		]),
	).toEqual(['--upload-source-maps'])
})

test('reads and strips --name flags', () => {
	expect(
		readNameFlag(['--name', 'kody-production', '--var', 'APP_COMMIT_SHA:abc']),
	).toBe('kody-production')
	expect(readNameFlag(['--name=kody-pr-2055'])).toBe('kody-pr-2055')
	expect(
		omitNameFlag(['--name', 'kody-production', '--var', 'APP_COMMIT_SHA:abc']),
	).toEqual(['--var', 'APP_COMMIT_SHA:abc'])
})
