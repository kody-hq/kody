import { expect, test } from 'vitest'
import { readPublishedPackageLicense } from './package-license.ts'

const mitText = `MIT License

Copyright (c) 2026 Kody

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction.`

test.each([
	[
		'reads the package.json license field',
		{ 'package.json': JSON.stringify({ name: '@kody/a', license: ' MIT ' }) },
		'MIT',
	],
	[
		'reads the package.json license field',
		{ 'package.json': JSON.stringify({ license: '(MIT OR Apache-2.0)' }) },
		'(MIT OR Apache-2.0)',
	],
	[
		'reads the legacy license object and licenses array',
		{ 'package.json': JSON.stringify({ license: { type: 'ISC' } }) },
		'ISC',
	],
	[
		'reads the legacy license object and licenses array',
		{
			'package.json': JSON.stringify({
				licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }],
			}),
		},
		'(MIT OR Apache-2.0)',
	],
	[
		'falls back to a root LICENSE file when package.json declares nothing',
		{
			'package.json': JSON.stringify({ name: '@kody/game-starter' }),
			LICENSE: mitText,
		},
		'MIT',
	],
	[
		'falls back to a root LICENSE file when package.json declares nothing',
		{
			'package.json': JSON.stringify({
				license: 'SEE LICENSE IN LICENSE.md',
			}),
			'LICENSE.md': mitText,
		},
		'MIT',
	],
	[
		'falls back to a root LICENSE file when package.json declares nothing',
		{
			'package.json': '{',
			'license.txt':
				'Apache License\n                           Version 2.0, January 2004',
		},
		'Apache-2.0',
	],
	[
		'a license field wins over the legacy licenses array',
		{
			'package.json': JSON.stringify({
				license: 'MIT',
				licenses: [{ type: 'GPL-2.0' }],
			}),
		},
		'MIT',
	],
	[
		'SEE LICENSE IN reads only the named file',
		{
			'package.json': JSON.stringify({
				license: 'SEE LICENSE IN ./TERMS.md',
			}),
			'TERMS.md': mitText,
			LICENSE: 'Apache License\nVersion 2.0, January 2004',
		},
		'MIT',
	],
	[
		'SEE LICENSE IN reads only the named file',
		{
			'package.json': JSON.stringify({ license: 'SEE LICENSE IN TERMS.md' }),
			'TERMS.md': 'Proprietary. All rights reserved.',
			LICENSE: mitText,
		},
		'',
	],
	[
		'returns an empty string when no license is declared or recognized',
		{
			'package.json': JSON.stringify({ name: '@kody/a', license: '' }),
			'README.md': '# a',
		},
		'',
	],
	[
		'returns an empty string when no license is declared or recognized',
		{
			'package.json': JSON.stringify({ name: '@kody/a' }),
			LICENSE: 'All rights reserved.',
		},
		'',
	],
	[
		'returns an empty string when no license is declared or recognized',
		{
			'package.json': JSON.stringify({ name: '@kody/a' }),
			'vendor/lib/LICENSE': mitText,
		},
		'',
	],
] as const)('%s (#%#)', (_scenario, files, expected) => {
	expect(readPublishedPackageLicense(files)).toBe(expected)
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
