import { expect, test } from 'vitest'
import { readPublishedPackageLicense } from './package-license.ts'

const mitText = `MIT License

Copyright (c) 2026 Kody

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction.`

test('reads the package.json license field', () => {
	expect(
		readPublishedPackageLicense({
			'package.json': JSON.stringify({ name: '@kody/a', license: ' MIT ' }),
		}),
	).toBe('MIT')
	expect(
		readPublishedPackageLicense({
			'package.json': JSON.stringify({ license: '(MIT OR Apache-2.0)' }),
		}),
	).toBe('(MIT OR Apache-2.0)')
})

test('reads the legacy license object and licenses array', () => {
	expect(
		readPublishedPackageLicense({
			'package.json': JSON.stringify({ license: { type: 'ISC' } }),
		}),
	).toBe('ISC')
	expect(
		readPublishedPackageLicense({
			'package.json': JSON.stringify({
				licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }],
			}),
		}),
	).toBe('(MIT OR Apache-2.0)')
})

test('falls back to a root LICENSE file when package.json declares nothing', () => {
	expect(
		readPublishedPackageLicense({
			'package.json': JSON.stringify({ name: '@kody/game-starter' }),
			LICENSE: mitText,
		}),
	).toBe('MIT')
	expect(
		readPublishedPackageLicense({
			'package.json': JSON.stringify({ license: 'SEE LICENSE IN LICENSE.md' }),
			'LICENSE.md': mitText,
		}),
	).toBe('MIT')
	expect(
		readPublishedPackageLicense({
			'package.json': '{',
			'license.txt':
				'Apache License\n                           Version 2.0, January 2004',
		}),
	).toBe('Apache-2.0')
})

test('a license field wins over the legacy licenses array', () => {
	expect(
		readPublishedPackageLicense({
			'package.json': JSON.stringify({
				license: 'MIT',
				licenses: [{ type: 'GPL-2.0' }],
			}),
		}),
	).toBe('MIT')
})

test('SEE LICENSE IN reads only the named file', () => {
	expect(
		readPublishedPackageLicense({
			'package.json': JSON.stringify({ license: 'SEE LICENSE IN ./TERMS.md' }),
			'TERMS.md': mitText,
			LICENSE: 'Apache License\nVersion 2.0, January 2004',
		}),
	).toBe('MIT')
	expect(
		readPublishedPackageLicense({
			'package.json': JSON.stringify({ license: 'SEE LICENSE IN TERMS.md' }),
			'TERMS.md': 'Proprietary. All rights reserved.',
			LICENSE: mitText,
		}),
	).toBe('')
})

test('tells LGPL 3 apart from GPL 3', () => {
	const preamble =
		'Version 3, 29 June 2007\n\nCopyright (C) 2007 Free Software Foundation'
	expect(
		readPublishedPackageLicense({
			LICENSE: `Copyright (c) 2026 ${'A Long Company Name, '.repeat(12)}\n\nGNU LESSER GENERAL PUBLIC LICENSE\n${preamble}\nThis version of the GNU Lesser General Public License incorporates\nthe terms and conditions of version 3 of the GNU General Public\nLicense, supplemented by the additional permissions listed below.`,
		}),
	).toBe('LGPL-3.0')
	expect(
		readPublishedPackageLicense({
			LICENSE: `GNU GENERAL PUBLIC LICENSE\n${preamble}\n${'Terms. '.repeat(40)}\nIf this is what you want to do, use the GNU Lesser General Public License instead of this License.`,
		}),
	).toBe('GPL-3.0')
})

test('returns an empty string when no license is declared or recognized', () => {
	expect(
		readPublishedPackageLicense({
			'package.json': JSON.stringify({ name: '@kody/a', license: '' }),
			'README.md': '# a',
		}),
	).toBe('')
	expect(
		readPublishedPackageLicense({
			'package.json': JSON.stringify({ name: '@kody/a' }),
			LICENSE: 'All rights reserved.',
		}),
	).toBe('')
	// A LICENSE file in a subdirectory is not the package's license.
	expect(
		readPublishedPackageLicense({
			'package.json': JSON.stringify({ name: '@kody/a' }),
			'vendor/lib/LICENSE': mitText,
		}),
	).toBe('')
})
