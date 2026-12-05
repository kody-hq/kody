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
		spdx: 'LGPL-3.0',
		// Both texts name the other license, so match the LGPL's own clause.
		matches: (text) =>
			text.includes(
				'this version of the gnu lesser general public license incorporates the terms and conditions of version 3 of the gnu general public license',
			),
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

function licenseTextSpdx(content: string): string {
	const text = content.toLowerCase().replace(/\s+/g, ' ')
	return (
		licenseTextMatchers.find((matcher) => matcher.matches(text))?.spdx ?? ''
	)
}

function declaredLicenseType(entry: unknown): string {
	const value =
		typeof entry === 'object' && entry !== null
			? (entry as { type?: unknown }).type
			: entry
	return typeof value === 'string' ? value.trim() : ''
}

/** The manifest's license, '' for an unreadable named file, null when absent. */
function readManifestLicense(files: Record<string, string>): string | null {
	const packageJsonContent = files['package.json']
	if (!packageJsonContent) return null
	let manifest: unknown
	try {
		manifest = JSON.parse(packageJsonContent)
	} catch {
		return null
	}
	if (typeof manifest !== 'object' || manifest === null) return null
	const { license, licenses } = manifest as {
		license?: unknown
		licenses?: unknown
	}
	const declared = declaredLicenseType(license)
	if (declared) {
		const seeFile = /^see licen[cs]e in\s+(.+)$/i.exec(declared)?.[1]?.trim()
		if (!seeFile) return declared
		const named = files[seeFile.replace(/^\.\//, '')]
		return named ? licenseTextSpdx(named) : ''
	}
	const types = (Array.isArray(licenses) ? licenses : [])
		.map(declaredLicenseType)
		.filter(Boolean)
	if (types.length === 0) return null
	return types.length > 1 ? `(${types.join(' OR ')})` : types[0]!
}

function readLicenseFile(files: Record<string, string>): string {
	for (const [path, content] of Object.entries(files)) {
		if (!licenseFileNamePattern.test(path)) continue
		const spdx = licenseTextSpdx(content)
		if (spdx) return spdx
	}
	return ''
}

export function readPublishedPackageLicense(
	files: Record<string, string>,
): string {
	return readManifestLicense(files) ?? readLicenseFile(files)
}
