import { css } from '@tokenami/css'
import type { AccountPackagePublishDiffFile } from '#universal/loader-data.ts'
import { reviewFilename } from '#universal/review-filename.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { renderIcon } from './icon.tsx'

export function PublishDiffList(props: {
	files: Array<AccountPackagePublishDiffFile>
	omittedCount: number
	heading?: string
}) {
	return (
		<section
			data-testid="package-publish-diff"
			{...css({ '--display': 'grid', '--gap': spacing.sm })}
		>
			<h3
				{...css({
					'--margin': 0,
					'--font-size': typography.fontSize.base,
					'--font-weight': typography.fontWeight.semibold,
					'--color': colors.text,
				})}
			>
				{props.heading ??
					(props.files.length === 0
						? 'Could not load a file diff for these commits'
						: `${props.files.length} file${props.files.length === 1 ? '' : 's'} changed`)}
			</h3>
			{props.omittedCount > 0 ? (
				<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
					{props.omittedCount} more file
					{props.omittedCount === 1 ? '' : 's'} omitted.
				</p>
			) : null}
			{props.files.length > 0 ? (
				<ul aria-label="Changed files" className={diffFilesClass}>
					{props.files.map((file) => (
						<li key={file.path}>
							<details
								data-testid="package-publish-diff-file"
								data-status={file.status}
								className={diffFileClass}
							>
								<summary className={diffSummaryClass}>
									{renderIcon('chevron-right')}
									<span className={diffStatusClass}>{file.status}</span>
									<code
										{...css({
											'--direction': 'ltr',
											'--unicode-bidi': 'isolate',
										})}
									>
										{reviewFilename(file.path)}
									</code>
								</summary>
								{file.binary ? (
									<PublishDiffBinaryChange binary={file.binary} />
								) : file.patch ? (
									<pre className={diffPatchClass}>{file.patch}</pre>
								) : (
									<p className={diffUnavailableClass}>
										Preview unavailable for this file.
									</p>
								)}
							</details>
						</li>
					))}
				</ul>
			) : null}
		</section>
	)
}

function shortBinaryHash(
	binary: NonNullable<AccountPackagePublishDiffFile['binary']>['before'],
) {
	return binary ? binary.sha256.slice(0, 12) : 'none'
}

function PublishDiffBinaryChange({
	binary,
}: {
	binary: NonNullable<AccountPackagePublishDiffFile['binary']>
}) {
	const current = binary.after ?? binary.before
	const wasm = binary.after?.wasm ?? null
	return (
		<div data-testid="package-publish-diff-binary" className={diffBinaryClass}>
			<p {...css({ '--margin': 0 })}>
				Binary changed (<code>{shortBinaryHash(binary.before)}</code> to{' '}
				<code>{shortBinaryHash(binary.after)}</code>)
				{current ? `, ${current.byteSize.toLocaleString()} bytes` : ''}
			</p>
			{binary.after ? (
				<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
					SHA-256 <code>{binary.after.sha256}</code>
				</p>
			) : null}
			{wasm ? (
				<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
					WebAssembly imports:{' '}
					{wasm.imports.length > 0 ? wasm.imports.join(', ') : 'none'}. Exports:{' '}
					{wasm.exports.length > 0 ? wasm.exports.join(', ') : 'none'}.
				</p>
			) : null}
		</div>
	)
}

const [diffBinaryClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--padding': 'var(--space_sm)',
	'--border-top': '1px solid var(--color_border)',
	'--font-size': 'var(--size_sm)',
	'--color': 'var(--color_text)',
	'--{&_code}_font': '500 0.8rem/1.3 var(--font_mono)',
	'--{&_code}_word-break': 'break-all',
})()

const [diffFilesClass] = css.compose({
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
	'--border-radius': 'var(--radius_md)',
	'--border': '1px solid var(--color_border)',
	'--background-color': 'var(--color_background)',
	'--overflow': 'hidden',
	'--{&>li+li}_border-block-start': '1px solid var(--color_border)',
})()

const [diffFileClass] = css.compose({
	'--{&[open]>summary>[data-icon]}_transform': 'rotate(90deg)',
})()

const [diffSummaryClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_xs)',
	'--padding': 'var(--space_sm)',
	'--cursor': 'pointer',
	'--color': 'var(--color_text)',
	'--{&::-webkit-details-marker}_display': 'none',
	'--hover_background-color': 'var(--color_primary-softest)',
	'--focus-visible_outline': '2px solid var(--color_primary)',
	'--focus-visible_outline-offset': '-2px',
	'--{&>[data-icon]}_flex-shrink': 0,
	'--{&>[data-icon]}_color': 'var(--color_text-muted)',
	'--motion_{&>[data-icon]}_transition': 'transform 150ms ease',
	'--{&_code}_font': '500 0.85rem/1.3 var(--font_mono)',
	'--{&_code}_overflow-wrap': 'anywhere',
})()

const [diffStatusClass] = css.compose({
	'--flex-shrink': 0,
	'--font-size': 'var(--size_xs)',
	'--font-weight': 'var(--weight_semibold)',
	'--text-transform': 'uppercase',
	'--letter-spacing': '0.04em',
	'--color': 'var(--color_text-muted)',
})()

const [diffPatchClass] = css.compose({
	'--margin': 0,
	'--padding': 'var(--space_sm)',
	'--overflow-x': 'auto',
	'--border-top': '1px solid var(--color_border)',
	'--font': '400 0.78rem/1.45 var(--font_mono)',
	'--white-space': 'pre-wrap',
	'--color': 'var(--color_text)',
})()

const [diffUnavailableClass] = css.compose({
	'--margin': 0,
	'--padding': 'var(--space_sm)',
	'--border-top': '1px solid var(--color_border)',
	'--color': 'var(--color_text-muted)',
})()
