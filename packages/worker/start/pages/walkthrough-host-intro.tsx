import { compactCorners } from '../components/control-corners.ts'
import { mergeProps } from '@base-ui/react/merge-props'
import { css, type TokenamiProperties } from '@tokenami/css'
import { publicAsset } from '../public-assets.ts'

import type { CSSProperties } from 'react'
import {
	listWalkthroughHostOptions,
	replaceWalkthroughHost,
	walkthroughHostMarkUrl,
	walkthroughHostSlotLabel,
	type WalkthroughHostPick,
	type WalkthroughHostSlot,
} from '#universal/walkthrough-hosts.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'

/**
 * Story setup for the How Kody works transcript and the homepage loop.
 * `sentence` is the guide lead. `picker` is the homepage chooser.
 * Changing a select updates conversation marks through `onHostsChange`.
 * Native option markup must survive HTML parsing in every supported browser.
 * The selected agent mark sits outside the select for the same reason.
 *
 * Keep browser translators from replacing the live select and label nodes
 * while host selection updates the transcript (KODY-7N).
 */
export function WalkthroughHostIntro(props: {
	hosts: WalkthroughHostPick
	onHostsChange: (hosts: WalkthroughHostPick) => void
	variant?: 'sentence' | 'picker'
}) {
	function changeSlot(slot: WalkthroughHostSlot, hostId: string) {
		const next = replaceWalkthroughHost(props.hosts, slot, hostId)
		if (next === props.hosts) return
		props.onHostsChange(next)
	}

	const hosts = props.hosts
	if (props.variant === 'picker') {
		return (
			<div
				translate="no"
				{...mergeProps({ className: 'notranslate' }, css(pickerCss))}
			>
				<p {...css(pickerLeadCss)}>Choose three agents you use:</p>
				<p {...css(pickerSentenceCss)}>
					I use {renderHostSelect(hosts, 'coding', changeSlot)} for daily
					coding, {renderHostSelect(hosts, 'invoke', changeSlot)} for phone
					chat, and sometimes {renderHostSelect(hosts, 'notify', changeSlot)}{' '}
					for coding too.
				</p>
			</div>
		)
	}
	return (
		<span translate="no" className="notranslate">
			Let&apos;s say you use {renderHostSelect(hosts, 'coding', changeSlot)} as
			your regular coding agent, {renderHostSelect(hosts, 'invoke', changeSlot)}{' '}
			as your chat agent on your phone, and{' '}
			{renderHostSelect(hosts, 'notify', changeSlot)} as another agent you
			sometimes use. Here&apos;s an example of conversations you might have with
			them when they&apos;re connected to Kody.
		</span>
	)
}

function renderHostSelect(
	hosts: WalkthroughHostPick,
	slot: WalkthroughHostSlot,
	onChange: (slot: WalkthroughHostSlot, hostId: string) => void,
	label: string = walkthroughHostSlotLabel(slot),
) {
	const selected = hosts[slot]
	const options = listWalkthroughHostOptions(hosts, slot)
	return (
		<span
			{...css({
				'--display': 'inline-block',
				'--position': 'relative',
				'--vertical-align': 'middle',
				'--max-width': '100%',
			})}
		>
			<span
				{...mergeProps(
					{ className: 'walkthrough-host-mark' },
					css(
						optionMarkCss,
						{
							'--position': 'absolute',
							'--left': '0.65em',
							'--top': '50%',
							'--transform': 'translateY(-50%)',
							'--pointer-events': 'none',
						},
						{
							'--chip-icon': `url("${publicAsset(walkthroughHostMarkUrl(selected))}")`,
						} as CSSProperties,
					),
				)}
				aria-hidden="true"
			/>
			{/* oxlint-disable-next-line kody-custom/no-raw-form-control -- inline select set in running prose */}
			<select
				aria-label={label}
				value={selected.id}
				translate="no"

				{...mergeProps({ className: 'notranslate' }, css(selectCss))}
				onChange={(event) => onChange(slot, event.currentTarget.value)}
			>
				{options.map((host) => (
					<option key={host.id} value={host.id}>
						{host.label}
					</option>
				))}
			</select>
		</span>
	)
}

const pickerCss = {
	'--display': 'grid',
	'--gap': spacing.sm,
} satisfies TokenamiProperties

const pickerLeadCss = {
	'--margin': 0,
	'--color': colors.text,
	'--font-weight': 650,
} satisfies TokenamiProperties

const pickerSentenceCss = {
	'--margin': 0,
	'--line-height': 1.7,
} satisfies TokenamiProperties

const optionMarkCss = {
	'--width': '0.85em',
	'--height': '0.85em',
	'--flex': 'none',
	'--background': 'currentColor',
	'--mask-image': 'var(--chip-icon)',
	'--mask-position': 'center',
	'--mask-size': 'contain',
	'--mask-repeat': 'no-repeat',
} satisfies TokenamiProperties

// Keep the select native, including in browsers that support customizable selects.
const [, selectCss] = css.compose({
	includes: [compactCorners],
	'--appearance': 'none',
	'--background-image': 'var(--select-caret)',
	'--background-repeat': 'no-repeat',
	'--background-position': 'right 0.5em center',
	'--background-size': '8px 5px',
	'--display': 'inline-block',
	'--vertical-align': 'middle',
	'--max-width': '100%',
	'--min-height': '24px',
	'--margin': '0 var(--space_xs)',
	'--padding':
		'var(--space_xs) calc(var(--space_sm) + var(--space_md)) var(--space_xs) var(--space_lg)',
	'--border': '1px solid var(--color_border)',
	'--background-color': 'var(--color_surface)',
	'--color': 'var(--color_text)',
	'--font-weight': 650,
	'--line-height': 1,
	'--cursor': 'pointer',
	'--{&:hover,&:focus-visible}_border-color': 'var(--color_primary)',
	'--{&:hover,&:focus-visible}_color': 'var(--color_primary-text)',
})()
