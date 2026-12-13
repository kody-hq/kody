import { expect, test } from 'vitest'
import {
	batchOverflowError,
	buildEntityBatchResponse,
} from './search-entity-batch.ts'
import type { SearchEntityDetailStructured } from './search-format-types.ts'

type FakeDetail = {
	guideId: string
	slug: string
	bodyChars: number
}

const sections = Array.from({ length: 18 }, (_, index) => ({
	title: `Section ${index}`,
	slug: `section-${index}`,
	level: 2,
	entityRef: `guide:shared#section-${index}`,
}))

function format(detail: FakeDetail) {
	const description = `${detail.guideId} description `.repeat(20)
	const structured: SearchEntityDetailStructured = {
		kind: 'entity',
		type: 'guide',
		id: detail.guideId,
		entityRef: `guide:${detail.guideId}#${detail.slug}`,
		title: detail.guideId,
		description,
		usage: `search({ entity: "guide:${detail.guideId}#${detail.slug}" })`,
		category: 'platform',
		slug: detail.guideId,
		body: 'x'.repeat(detail.bodyChars),
		bodyMode: 'section',
		section: { title: detail.slug, slug: detail.slug },
		lines: null,
		sections,
		provider: null,
		lastVerified: null,
	}
	return {
		markdown: description,
		structured,
	}
}

function entries(details: Array<FakeDetail>) {
	return details.map((detail) => ({
		ok: true as const,
		entityRef: `guide:${detail.guideId}#${detail.slug}`,
		detail,
	}))
}

function measureLegacy(details: Array<FakeDetail>) {
	return JSON.stringify(details.map((detail) => format(detail).structured))
		.length
}

test('tight budgets drop guide section lists before a requested body', () => {
	const details = [
		{ guideId: 'one', slug: 'a', bodyChars: 2_000 },
		{ guideId: 'two', slug: 'b', bodyChars: 2_000 },
	]
	const full = measureLegacy(details)
	const sectionsChars = JSON.stringify(sections).length
	const maxChars = full - sectionsChars
	const batch = buildEntityBatchResponse({
		entries: entries(details),
		format,
		maxChars,
	})
	expect(batch.result).toEqual(
		details.map((detail) =>
			expect.objectContaining({
				entityRef: `guide:${detail.guideId}#${detail.slug}`,
				body: 'x'.repeat(2_000),
				sections: [],
				sectionsOmitted: true,
			}),
		),
	)

	const tooBig = buildEntityBatchResponse({
		entries: entries([
			{ guideId: 'one', slug: 'a', bodyChars: 2_000 },
			{ guideId: 'two', slug: 'b', bodyChars: 20_000 },
		]),
		format,
		maxChars: 10_000,
	})
	expect(tooBig.result[1]).toEqual({
		entityRef: 'guide:two#b',
		error: batchOverflowError,
	})
	expect(tooBig.result[0]).toMatchObject({ sections })
	expect(tooBig.accepted).toHaveLength(1)
})
