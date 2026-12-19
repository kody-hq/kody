import { expect, test } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { AllowedPackagesPicker } from './allowed-packages-picker.tsx'
import type { ComboboxOption } from './combobox.tsx'

const sampleOptions: Array<ComboboxOption> = [
	{ id: 'pkg_alpha', label: 'alpha-pkg', keywords: ['pkg_alpha', 'Alpha'] },
	{ id: 'pkg_beta', label: 'beta-pkg', keywords: ['pkg_beta', 'Beta'] },
]

test('renders single searchable checkbox list even when 0 packages are selected', () => {
	const html = renderToStaticMarkup(
		<AllowedPackagesPicker
			id="test-picker"
			options={sampleOptions}
			selected={[]}
			showScopeRadios={false}
			unknownLabel="Unknown package"
			emptyText="No packages selected yet."
			onChange={() => {}}
		/>,
	)

	expect(html).toContain('placeholder="Search packages"')
	expect(html).toContain('aria-label="Search packages"')
	expect(html).toContain('aria-label="Select package alpha-pkg"')
	expect(html).toContain('aria-label="Select package beta-pkg"')
	expect(html).toContain('No packages selected yet.')
	expect(html).not.toContain('role="combobox"')
})

test('respects custom placeholder and keeps unknown selected ids visible alongside eligible packages', () => {
	const html = renderToStaticMarkup(
		<AllowedPackagesPicker
			id="test-picker"
			placeholder="Filter installed packages"
			options={sampleOptions}
			selected={['pkg_missing', 'pkg_beta']}
			unknownLabel="Missing package"
			onChange={() => {}}
		/>,
	)

	expect(html).toContain('placeholder="Filter installed packages"')
	expect(html).toContain('Missing package')
	expect(html).toContain('pkg_missing')
	expect(html).toContain('aria-label="Select package pkg_missing"')
	expect(html).toMatch(/data-testid="test-picker-count-badge"[^>]*>2</)
})

test('readOnly mode renders only selected packages without checkboxes', () => {
	const html = renderToStaticMarkup(
		<AllowedPackagesPicker
			id="test-readonly"
			options={sampleOptions}
			selected={['pkg_alpha']}
			showScopeRadios={false}
			readOnly
			unknownLabel="Unknown package"
			onChange={() => {}}
		/>,
	)

	expect(html).toContain('alpha-pkg')
	expect(html).not.toContain('beta-pkg')
	expect(html).not.toContain('type="checkbox"')
})

test('shows choicesStatus while loading and noOptionsText when org has no packages', () => {
	const loadingHtml = renderToStaticMarkup(
		<AllowedPackagesPicker
			id="test-loading"
			options={[]}
			selected={[]}
			showScopeRadios={false}
			unknownLabel="Unknown package"
			noOptionsText="This org has no packages yet."
			choicesStatus="Loading packages..."
			onChange={() => {}}
		/>,
	)
	expect(loadingHtml).toContain('role="status"')
	expect(loadingHtml).toContain('Loading packages...')
	expect(loadingHtml).not.toContain('This org has no packages yet.')

	const emptyOrgHtml = renderToStaticMarkup(
		<AllowedPackagesPicker
			id="test-empty"
			options={[]}
			selected={[]}
			showScopeRadios={false}
			unknownLabel="Unknown package"
			noOptionsText="This org has no packages yet."
			onChange={() => {}}
		/>,
	)
	expect(emptyOrgHtml).toContain('This org has no packages yet.')
})
