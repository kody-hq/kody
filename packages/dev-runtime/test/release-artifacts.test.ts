import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
	createLocalWorkerConfig,
	localWorkerNames,
} from '../src/local-config.ts'

test('generated local config excludes absolute Wrangler metadata paths', () => {
	const config = createLocalWorkerConfig({
		worker: 'origin',
		config: {
			configPath: '/checkout/wrangler.jsonc',
			userConfigPath: '/checkout/wrangler.jsonc',
			name: 'origin',
		},
		main: 'index.js',
	})
	assert.equal(config.configPath, undefined)
	assert.equal(config.userConfigPath, undefined)
	assert.equal(config.name, 'origin')
})

const workers = new URL('../dist/workers/', import.meta.url)

test(
	'packaged workers omit Wrangler build timestamp files',
	{ skip: !existsSync(workers) && 'build @kodycodes/dev-runtime first' },
	() => {
		for (const worker of [...localWorkerNames, 'mock-cloudflare']) {
			assert.equal(existsSync(new URL(`${worker}/README.md`, workers)), false)
		}
		const config = JSON.parse(
			readFileSync(new URL('origin/wrangler.json', workers), 'utf8'),
		)
		assert.equal(config.configPath, undefined)
		assert.equal(config.userConfigPath, undefined)
	},
)
