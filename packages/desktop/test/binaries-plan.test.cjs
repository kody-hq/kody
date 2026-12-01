const assert = require('node:assert/strict')
const { test } = require('node:test')
const { binariesPlan } = require('../scripts/binaries-plan.cjs')
const { releasePlan } = require('../scripts/release-plan.cjs')

function legs(plan) {
	return plan.include.map((target) => `${target.platform} ${target.arch}`)
}

test('pull requests build every release target except win arm64', () => {
	assert.deepEqual(legs(binariesPlan('pull_request')), [
		'mac arm64',
		'mac x64',
		'win x64',
		'linux x64',
		'linux arm64',
	])
})

test('main pushes and manual runs build every release target', () => {
	for (const event of ['push', 'workflow_dispatch']) {
		assert.deepEqual(binariesPlan(event), releasePlan({}).matrix)
	}
})
