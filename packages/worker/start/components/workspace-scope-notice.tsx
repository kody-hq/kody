import { css } from '@tokenami/css'
import {
	workspaceScopeActionLabel,
	workspaceScopeKind,
	type WorkspaceScopeKind,
} from '#universal/workspace-scope.ts'

export type WorkspaceScopeNoticeProps = {
	action: 'Creating in' | 'Saving to' | 'Running as' | 'Connecting in'
	slug: string
	personal: boolean
	/** Optional extra line under the chip (e.g. credential vs compute). */
	detail?: string | null
	testId?: string
}

/**
 * Persistent workspace identity on create/connect/setup surfaces so people
 * and agents see which org owns the resource before they commit.
 */
export function WorkspaceScopeNotice(props: WorkspaceScopeNoticeProps) {
	const kind: WorkspaceScopeKind = workspaceScopeKind(props.personal)
	return (
		<div
			className={noticeClass}
			data-testid={props.testId ?? 'workspace-scope-notice'}
			data-workspace-kind={kind}
			data-workspace-slug={props.slug}
		>
			<p className={labelClass}>
				{workspaceScopeActionLabel(props.action, {
					slug: props.slug,
					kind,
				})}
			</p>
			{props.detail ? <p className={detailClass}>{props.detail}</p> : null}
		</div>
	)
}

const [noticeClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--padding': 'var(--space_sm) var(--space_md)',
	'--border-radius': 'var(--radius_md)',
	'--border': '1px solid var(--color_border)',
	'--background': 'var(--color_primary-softest)',
	'--min-width': '0',
})()

const [labelClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_sm)',
	'--font-weight': 'var(--weight_semibold)',
	'--color': 'var(--color_text)',
	'--overflow-wrap': 'anywhere',
})()

const [detailClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_sm)',
	'--color': 'var(--color_text-muted)',
	'--overflow-wrap': 'anywhere',
})()
