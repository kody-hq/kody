import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
	suggestKnownCliOption,
	unknownCliOptionError,
} from '../src/unknown-cli-option.js'

const known = ['code', 'file', 'local', 'invoke']

test('suggestKnownCliOption prefers a hyphen suffix over a shorter prefix', () => {
	assert.equal(suggestKnownCliOption('--code-file', known), '--file')
	assert.equal(suggestKnownCliOption('--file', known), '--file')
	assert.equal(suggestKnownCliOption('--fil', known), null)
})

test('unknownCliOptionError names the closest valid flag', () => {
	assert.match(
		unknownCliOptionError('--code-file', known).message,
		/Unknown option "--code-file"\. Did you mean --file\?/,
	)
	assert.match(
		unknownCliOptionError('--wat', known).message,
		/Unknown option "--wat"\. Run `kody --help` for usage\./,
	)
})
