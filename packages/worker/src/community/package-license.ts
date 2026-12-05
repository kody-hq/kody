/**
 * The license a published package declares, for its community listing.
 * package.json `license` wins (an SPDX expression, or the `{ type }` object and
 * `licenses: [{ type }]` array npm also accepts). Without one, a root LICENSE
 * file whose text is a well-known license names it. Returns '' when neither
 * names a license.
 */

const licenseFileNamePattern = /^(?:licen[cs]e|copying)(?:\.(?:md|txt))?$/i

const licenseTextMatchers: ReadonlyArray<{
	spdx: string
	matches: (text: string) => boolean
}> = [
	{
		spdx: 'MIT',
		matches: (text) =>
			text.includes(
				'permission is hereby granted, free of charge, to any person obtaining a copy',
			),
	},
	{
		spdx: 'Apache-2.0',
		matches: (text) =>
			text.includes('apache license') && text.includes('version 2.0'),
	},
	{
		spdx: 'ISC',
		matches: (text) =>
			text.includes(
				'permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted',
			),
	},
	{
		spdx: 'BSD-3-Clause',
		matches: (text) =>
			text.includes('redistribution and use in source and binary forms') &&
			text.includes('neither the name'),
	},
	{
		spdx: 'BSD-2-Clause',
		matches: (text) =>
			text.includes('redistribution and use in source and binary forms'),
	},
	{
		spdx: 'MPL-2.0',
		matches: (text) => text.includes('mozilla public license version 2.0'),
	},
	{
		spdx: 'GPL-3.0',
		matches: (text) =>
			text.includes('gnu general public license') &&
			text.includes('version 3, 29 june 2007'),
	},
	{
		spdx: 'Unlicense',
		matches: (text) =>
			text.includes(
				'this is free and unencumbered software released into the public domain',
			),
	},
]

function readManifestLicense(packageJsonContent: string | undefined): string {
	if (!packageJsonContent) return ''
	let manifest: unknown
	try {
		manifest = JSON.parse(packageJsonContent)
	} catch {
		return ''
	}
	if (typeof manifest !== 'object' || manifest === null) return ''
	const { license, licenses } = manifest as {
		license?: unknown
		licenses?: unknown
	}
	const declared = [
		license,
		...(Array.isArray(licenses) ? licenses : []),
	].flatMap((entry) => {
		const value =
			typeof entry === 'object' && entry !== null
				? (entry as { type?: unknown }).type
				: entry
		return typeof value === 'string' && value.trim() ? [value.trim()] : []
	})
	const [first] = declared
	// "SEE LICENSE IN <file>" points at a file; read that file instead.
	if (!first || /^see licen[cs]e in\b/i.test(first)) return ''
	return declared.length > 1 ? `(${declared.join(' OR ')})` : first
}

function readLicenseFile(files: Record<string, string>): string {
	for (const [path, content] of Object.entries(files)) {
		if (!licenseFileNamePattern.test(path)) continue
		const text = content.toLowerCase().replace(/\s+/g, ' ')
		const match = licenseTextMatchers.find((matcher) => matcher.matches(text))
		if (match) return match.spdx
	}
	return ''
}

export function readPublishedPackageLicense(
	files: Record<string, string>,
): string {
	return readManifestLicense(files['package.json']) || readLicenseFile(files)
}
