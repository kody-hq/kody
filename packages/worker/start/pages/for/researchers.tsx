/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { useState } from 'react'
import { Button } from '../../components/button.tsx'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	ForClose,
	ForHero,
	ForLedger,
	ForPage,
	ForSection,
	wrapCss,
	type ForPalette,
} from './kit.tsx'

const palette: ForPalette = {
	accent: ['oklch(0.46 0.18 352)', 'oklch(0.8 0.13 350)'],
	paper: ['oklch(0.978 0.012 128)', 'oklch(0.19 0.016 145)'],
	panel: ['oklch(0.935 0.028 130)', 'oklch(0.24 0.024 148)'],
}

/** Illustrative fin regrowth in millimeters, four fish from each clutch. */
const groups = [
	{
		name: 'Vehicle',
		first: 1,
		values: [2.3, 2.1, 2.45, 1.95, 2.2, 2.6, 2.05, 2.35, 1.85, 2.25, 2.5, 2.15],
	},
	{
		name: 'Inhibitor',
		first: 13,
		values: [0.9, 1.1, 0.75, 1.2, 1, 0.85, 1.9, 1.05, 0.95, 1.3, 0.8, 1.15],
	},
	{
		name: 'Washout',
		first: 25,
		values: [1.8, 1.95, 1.6, 2.1, 1.7, 1.75, 2.2, 1.5, 1.9, 1.65, 2, 1.85],
	},
] as const
const jitter = [-22, 14, -8, 24, 4, -16, 20, -26, 10, -4, 28, -14]

const fish = [
	{
		id: 3,
		group: 0,
		index: 2,
		file: '2026-03-16_tankA1_fish03.czi',
		dose: 'DMSO only, made up fresh on March 9',
		note: 'Ingunn measured this one twice. Both numbers are kept, 0.04 mm apart.',
	},
	{
		id: 19,
		group: 1,
		index: 6,
		file: '2026-03-16_tankB2_fish19.czi',
		dose: 'Inhibitor from box 3, D5, now used up',
		note: 'The one everybody asks about. Tank B2’s heater quit for a night on March 11, and the log is attached.',
	},
	{
		id: 32,
		group: 2,
		index: 7,
		file: '2026-03-18_tankC3_fish32.czi',
		dose: 'Inhibitor from box 3, D5, rinsed out on day 3',
		note: 'Smallest regrowth in its group. The upper lobe was already nicked in the day 0 photo.',
	},
] as const
type Fish = (typeof fish)[number]

const groupX = (group: number) => 125 + group * 132
const mmY = (mm: number) => 340 - mm * 100
const mean = (values: ReadonlyArray<number>) =>
	values.reduce((sum, value) => sum + value, 0) / values.length
const sem = (values: ReadonlyArray<number>) => {
	const middle = mean(values)
	const squares = values.reduce((sum, value) => sum + (value - middle) ** 2, 0)
	return Math.sqrt(squares / (values.length - 1) / values.length)
}

/** SVG type grows as the drawing shrinks, so it stays readable on a phone. */
const svgTextCss = (size: number, small: number, phone: number): CSSObject => ({
	fontSize: size,
	'&.mid': { textAnchor: 'middle' },
	'&.end': { textAnchor: 'end' },
	'@media (max-width: 1100px)': { fontSize: small },
	'@media (max-width: 600px)': { fontSize: phone },
})

function Axes() {
	return (
		<>
			{[0, 1, 2, 3].map((mm) => (
				<g key={mm}>
					<path d={`M54 ${mmY(mm)}H62`} className="axis" />
					<text x="46" y={mmY(mm) + 5} className="end">
						{mm}
					</text>
				</g>
			))}
			<path d="M62 40V340H458" className="axis" />
			<text transform="translate(17 190) rotate(-90)" className="mid">
				Fin regrowth, day 7 (mm)
			</text>
			{groups.map((group, index) => (
				<text key={group.name} x={groupX(index)} y="368" className="mid strong">
					{group.name}
				</text>
			))}
		</>
	)
}

function DotPlot({ selected }: { selected: Fish }) {
	const value = groups[selected.group].values[selected.index] ?? 0
	const x = groupX(selected.group) + (jitter[selected.index] ?? 0)
	const y = mmY(value)
	return (
		<svg
			viewBox="0 0 480 380"
			role="img"
			aria-label={`Dot plot of fin regrowth in three groups of twelve fish. Fish ${selected.id}, at ${value} millimeters, is circled.`}
			css={plotCss}
		>
			<Axes />
			<path d={`M${x + 12} ${y}H620`} className="leader near" />
			{groups.map((group, g) => (
				<g key={group.name} className={`g${g}`}>
					<path
						d={`M${groupX(g) - 38} ${mmY(mean(group.values))}h76`}
						className="mean"
					/>
					{group.values.map((mm, i) => (
						<circle
							key={mm}
							cx={groupX(g) + (jitter[i] ?? 0)}
							cy={mmY(mm)}
							r="6"
						/>
					))}
				</g>
			))}
			<circle key={selected.id} cx={x} cy={y} r="12" className="ring" />
		</svg>
	)
}

const planeX = 176
const rays = Array.from({ length: 17 }, (_, i) => (i - 8) / 8)

/** A tail fin under the scope. One millimeter is 80 units, scale bar included. */
function FinImage({ mm, id }: { mm: number; id: number }) {
	const length = mm * 80
	const reach = (t: number) => length * (0.68 + 0.32 * Math.abs(t) ** 1.5)
	const tipX = (t: number) => planeX + reach(t)
	const tipY = (t: number) => 165 + t * (88 + length * 0.17)
	const cutY = (t: number) => 165 + t * 88
	const round = (value: number) => Math.round(value * 10) / 10
	const edge = rays
		.map((t) => `L${round(tipX(t) + 5)} ${round(tipY(t))}`)
		.join('')
	return (
		<svg
			viewBox="0 0 440 330"
			role="img"
			aria-label={`Drawing of the tail fin of fish ${id}. New tissue extends ${mm} millimeters past the dashed amputation line.`}
			css={finCss}
		>
			<rect width="440" height="330" className="field" />
			<path
				d="M0 122C30 124 48 118 66 110V220C48 212 30 206 0 208Z"
				className="body"
			/>
			<path d="M0 144H62M0 165H66M0 186H62" className="pigment" />
			<path d={`M62 112L${planeX} 77V253L62 218Z`} className="membrane" />
			{rays.map((t) => (
				<path
					key={t}
					d={`M64 ${165 + t * 50}L${planeX} ${cutY(t)}`}
					className="ray"
				/>
			))}
			<g key={id} className="regrowth">
				<path
					d={`M${planeX} 77${edge}L${planeX} 253Z`}
					className="newMembrane"
				/>
				{rays.map((t) => {
					const forkX = planeX + reach(t) * 0.45
					const forkY = cutY(t) + (tipY(t) - cutY(t)) * 0.45
					return (
						<path
							key={t}
							d={`M${planeX} ${cutY(t)}L${round(forkX)} ${round(forkY)}L${round(tipX(t))} ${round(tipY(t) - 3)}M${round(forkX)} ${round(forkY)}L${round(tipX(t))} ${round(tipY(t) + 3)}`}
							className="newRay"
						/>
					)
				})}
			</g>
			<path d={`M${planeX} 58V272`} className="plane" />
			<path
				d={`M${planeX} 32v12M${planeX} 38H${planeX + length}M${planeX + length} 32v12`}
				className="measure"
			/>
			<text x={planeX - 10} y="44" className="end">
				{mm} mm
			</text>
			<path d="M20 304H100" className="scale" />
			<text x="110" y="310">
				1 mm
			</text>
			<text x="422" y="310" className="end">
				Fish {id}
			</text>
		</svg>
	)
}

function TracedFigure() {
	const [id, setId] = useState<number>(19)
	const selected = fish.find((one) => one.id === id) ?? fish[1]
	const value = groups[selected.group].values[selected.index] ?? 0
	return (
		<figure css={figureCss}>
			<div css={plateCss}>
				<div css={plotSideCss}>
					<DotPlot selected={selected} />
					<div role="group" aria-label="Trace a fish" css={chooserCss}>
						<span>Trace a dot</span>
						{fish.map((one) => (
							<Button
								key={one.id}
								size="sm"
								variant={one.id === id ? 'primary' : 'secondary'}
								aria-pressed={one.id === id}
								onClick={() => setId(one.id)}
							>
								Fish {one.id}
							</Button>
						))}
					</div>
				</div>
				<div css={traceSideCss}>
					<div css={finSeatCss}>
						<FinImage key={selected.id} mm={value} id={selected.id} />
					</div>
					<dl css={traceCss} aria-live="polite">
						<div>
							<dt>Image</dt>
							<dd>
								<code>{selected.file}</code>
							</dd>
						</div>
						<div>
							<dt>Data</dt>
							<dd>
								<code>regrowth.csv</code>, row {selected.id}
							</dd>
						</div>
						<div>
							<dt>Script</dt>
							<dd>
								<code>figure2.py</code>, as it ran on May 4
							</dd>
						</div>
						<div>
							<dt>Dosed</dt>
							<dd>{selected.dose}</dd>
						</div>
						<div>
							<dt>Fixed</dt>
							<dd>Whole-mount protocol, version 3</dd>
						</div>
						<div>
							<dt>Margin</dt>
							<dd>{selected.note}</dd>
						</div>
					</dl>
				</div>
			</div>
			<figcaption>
				<strong>Figure 2A.</strong> Tail fin regrowth seven days after
				amputation, 12 fish per group. Bars mark means. Illustrative data.
			</figcaption>
		</figure>
	)
}

const clutchShapes = [
	(x: number, y: number, r: number) => (
		<circle cx={x} cy={y} r={r} className="mark c0" />
	),
	(x: number, y: number, r: number) => (
		<rect
			x={x - r * 0.9}
			y={y - r * 0.9}
			width={r * 1.8}
			height={r * 1.8}
			className="mark c1"
		/>
	),
	(x: number, y: number, r: number) => (
		<path
			d={`M${x} ${y - r * 1.2}l${r * 1.2} ${r * 1.2}l${-r * 1.2} ${r * 1.2}l${-r * 1.2} ${-r * 1.2}Z`}
			className="mark c2"
		/>
	),
] as const
const clutchMean = (group: number, clutch: number) =>
	mean(groups[group]?.values.slice(clutch * 4, clutch * 4 + 4) ?? [0])

function SubmittedBars() {
	return (
		<svg
			viewBox="0 0 480 380"
			role="img"
			aria-label="The submitted version: three solid bars with error bars, no individual fish visible."
			css={plotCss}
		>
			<Axes />
			{groups.map((group, g) => {
				const top = mmY(mean(group.values))
				const error = sem(group.values) * 100
				return (
					<g key={group.name}>
						<rect
							x={groupX(g) - 36}
							y={top}
							width="72"
							height={340 - top}
							className="bar"
						/>
						<path
							d={`M${groupX(g)} ${top - error}V${top + error}M${groupX(g) - 9} ${top - error}h18M${groupX(g) - 9} ${top + error}h18`}
							className="axis"
						/>
					</g>
				)
			})}
		</svg>
	)
}

function RevisedPlot() {
	return (
		<svg
			viewBox="0 0 480 380"
			role="img"
			aria-label="The revised version: all 36 fish as small marks shaped by clutch, with a line joining the average of each clutch across groups."
			css={plotCss}
		>
			<Axes />
			{groups.map((group, g) => (
				<g key={group.name} opacity=".5">
					{group.values.map((mm, i) => (
						<g key={mm}>
							{clutchShapes[Math.floor(i / 4)]?.(
								groupX(g) + (jitter[i] ?? 0) * 1.3,
								mmY(mm),
								4.5,
							)}
						</g>
					))}
				</g>
			))}
			{clutchShapes.map((shape, clutch) => (
				<g key={clutch}>
					<path
						d={`M${groupX(0)} ${mmY(clutchMean(0, clutch))}L${groupX(1)} ${mmY(clutchMean(1, clutch))}L${groupX(2)} ${mmY(clutchMean(2, clutch))}`}
						className={`join c${clutch}`}
					/>
					{groups.map((group, g) => (
						<g key={group.name} className="big">
							{shape(groupX(g), mmY(clutchMean(g, clutch)), 9)}
						</g>
					))}
				</g>
			))}
			{clutchShapes.map((shape, clutch) => (
				<g key={clutch}>
					{shape(290 + clutch * 62, 24, 6)}
					<text x={302 + clutch * 62} y="29">
						{['i', 'ii', 'iii'][clutch]}
					</text>
				</g>
			))}
			<text x="274" y="29" className="end">
				Clutch
			</text>
		</svg>
	)
}

const review = [
	{
		ask: '“Bar graphs conceal the distribution. Individual animals should be shown.”',
		reply:
			'Redrawn from the same 36 rows, in the same fonts and at the journal’s column width.',
	},
	{
		ask: '“Fish from one clutch are not independent observations.”',
		reply:
			'Each clutch now has its own mark, and the comparison is rerun on clutch means. The old and new results sit next to each other so you can decide what the text should say.',
	},
	{
		ask: '“The authors should account for the high value in the inhibitor group.”',
		reply:
			'That’s fish 19. The draft reply cites the heater log and reports the test with and without it.',
	},
] as const

/** r RNA, p probes, i inhibitor, I the open tube, k left by a former member. */
const box = [
	'rrrrrrrrr',
	'rrrrrrr..',
	'ppppppp..',
	'.....Ii..',
	'.........',
	'kkkkkkkkk',
	'kkkkkkkkk',
	'kkkkk....',
	'.........',
] as const

function Cryobox() {
	return (
		<svg
			viewBox="0 0 470 492"
			role="img"
			aria-label="A nine by nine freezer box seen from above. Rows A to D hold RNA, probes and two inhibitor tubes. Rows F to H hold 23 gray tubes left by a former lab member."
			css={boxCss}
		>
			<path
				d="M40 34H444L456 46V466L444 478H40L28 466V46Z"
				className="carton"
			/>
			{box.map((row, r) => (
				<g key={r}>
					<text x="14" y={76 + r * 47} className="mid">
						{'ABCDEFGHI'[r]}
					</text>
					<text x={54 + r * 47} y="22" className="mid">
						{r + 1}
					</text>
					{[...row].map((kind, c) => {
						const x = 54 + c * 47
						const y = 70 + r * 47
						return kind === '.' ? (
							<circle key={c} cx={x} cy={y} r="16" className="empty" />
						) : (
							<g key={c} className={`tube ${kind}`}>
								<circle cx={x} cy={y} r="19" className="cap" />
								<circle cx={x} cy={y} r="13" className="insert" />
								<path
									d={`M${x - 7} ${y - 2}h14M${x - 5} ${y + 4}h${7 + ((r + c) % 3) * 2}`}
									className="ink"
								/>
							</g>
						)
					})}
				</g>
			))}
			<circle cx={54 + 5 * 47} cy={70 + 3 * 47} r="24" className="found" />
		</svg>
	)
}

const ignored = [
	'Transcriptional dynamics of appendage repair in teleosts',
	'A review of reviews on epimorphic regeneration',
	'Machine learning prediction of wound closure in rodent skin',
	'Osteoblast dedifferentiation: open questions',
	'Fin-inspired propulsion for soft underwater robots',
	'Correction to: Transcriptional dynamics of appendage repair',
	'Regenerative capacity across 14 species of killifish',
] as const

const year = [
	{
		said: '“Fin paper went in on Friday!”',
		where: 'Text to the lab, May',
		section: 'Products',
		line: 'One manuscript in revision, tied to Aim 1, with the data deposit it still needs.',
	},
	{
		said: '“Rosalba starts Monday, half on this grant.”',
		where: 'Email to the department, August',
		section: 'Participants',
		line: 'A new graduate student at 50 percent, with her start date and role.',
	},
	{
		said: '“Washout fish keep dying on day 9. Dropping to 7.”',
		where: 'Notebook entry, February',
		section: 'Changes and problems',
		line: 'Why the endpoint moved, when it moved and which experiments came after.',
	},
	{
		said: '“The 2025 paper? Accepted version’s in my Downloads.”',
		where: 'Tadeo, October',
		section: 'Publications',
		line: 'The accepted manuscript, found and ready to deposit, so its PMCID exists before the report asks for one.',
	},
] as const

export function Page() {
	return (
		<ForPage palette={palette}>
			<ForHero
				slug="researchers"
				layout="cinema"
				backdrop={{
					src: '/images/for/researchers-scope.webp',
					alt: 'Illustration of fluorescent tissue growing at the tips of fin rays.',
					position: '72% center',
				}}
				action="Build a lab notebook"
				lead="Click a dot and see the original image. Ask your AI agent to build that link for every figure with Kody. Add the tank logs and you can see why fish 19 stands out."
			/>
			<div css={[wrapCss, notebookCss]}>
				<TracedFigure />
			</div>

			<ForSection
				title="Reviewer 2 would like the bars replaced"
				lead="Comments come back in November. The postdoc who made the figure is in Trondheim now, and her laptop went with her. Your figure still remembers how it was made, so each request becomes a redrawn panel and a reply for you to argue with."
			>
				<div css={plotsCss}>
					<figure>
						<figcaption>Submitted in May</figcaption>
						<SubmittedBars />
					</figure>
					<figure>
						<figcaption>Ready for your revision</figcaption>
						<RevisedPlot />
					</figure>
				</div>
				<ol css={reviewCss}>
					{review.map((item) => (
						<li key={item.ask}>
							<p>{item.ask}</p>
							<p>{item.reply}</p>
						</li>
					))}
				</ol>
			</ForSection>

			<ForSection
				tone="panel"
				title="Somebody’s tubes are still in box 3"
				lead="Every −80 has a box like this one. Text a photo of the lid with one glove off, say what you took, and put it back before the alarm goes."
			>
				<div css={freezerCss}>
					<Cryobox />
					<div css={freezerNotesCss}>
						<div>
							<h3>D6 is the tube you’re looking for</h3>
							<p>
								It’s the inhibitor from Figure 2, same lot. One untouched
								aliquot is left after it, so the reorder is drafted in the
								purchasing system with the right grant code, waiting for Ingunn.
							</p>
						</div>
						<div>
							<h3>Row C has been thawed three times</h3>
							<p>
								“Took C2 for the in situ, back in at 4:15” is all the logging
								you do. When a probe reaches your limit, you hear about it
								before you hybridize with it.
							</p>
						</div>
						<div>
							<h3>F1 through H5 belong to Kjersti</h3>
							<p>
								She left in 2023. Her notebook says fin cDNA from the pilot. She
								gets one email with the list and a date, asks for nine tubes,
								and the other 14 wait for your yes before anyone bins them.
							</p>
						</div>
					</div>
				</div>
			</ForSection>

			<ForSection
				title="Fifty-eight papers matched. One changes step 6."
				lead="A keyword alert knows you typed “fin regeneration.” Yours has read your aims, your protocols and the last forty papers you saved, so it knows which abstract is worth your coffee."
			>
				<div css={paperCss}>
					<div css={abstractsCss}>
						<ul>
							{ignored.map((title) => (
								<li key={title}>{title}</li>
							))}
						</ul>
						<p>and 50 more you can skip</p>
					</div>
					<div css={protocolCss}>
						<h3>
							Overnight fixation at 4 °C preserves blastema signal in adult fins
						</h3>
						<p>
							Their supplement tests the exact step your lab has been
							complaining about since spring. Here’s the edit it suggests to
							your whole-mount protocol.
						</p>
						<ol start={5} css={stepsCss}>
							<li>Rinse fins twice in cold PBS.</li>
							<li>
								Fix in 4% PFA for <del>2 h at room temperature</del>{' '}
								<ins>overnight at 4 °C</ins>, rocking.
							</li>
							<li>Wash 3 × 10 min in PBST.</li>
						</ol>
						<p css={versionCss}>
							Version 3 stays attached to the 36 fish that were fixed with it.
							Version 4 begins with the next clutch, once you’ve tried it on
							spare fins.
						</p>
					</div>
				</div>
			</ForSection>

			<ForSection
				tone="panel"
				title="The progress report, out of things you already said"
				lead="You reported all of this once, to people who needed to know that day. By the time the funder’s form opens, the draft is made of your own words, sorted under their headings."
			>
				<ul css={yearCss}>
					{year.map((item) => (
						<li key={item.section}>
							<div>
								<p className="said">{item.said}</p>
								<p className="where">{item.where}</p>
							</div>
							<svg viewBox="0 0 90 20" aria-hidden="true">
								<path d="M2 10H86M78 3l8 7-8 7" />
							</svg>
							<div>
								<h3>{item.section}</h3>
								<p>{item.line}</p>
							</div>
						</li>
					))}
				</ul>
			</ForSection>

			<ForSection
				title="What’s been going on the lab card"
				lead="Each of these is good at one step of a paper. The bookkeeping between the steps has been yours. Describe the whole path once, from freezer to figure, and own the software that follows it."
			>
				<ForLedger
					rows={[
						{
							name: 'GraphPad Prism',
							price: 'Standard, academic personal: $265 per year',
							job: 'Statistics and publication graphs',
							instead:
								'Figures in your lab’s house style, redrawn from raw data whenever a fish, a test or a journal changes.',
						},
						{
							name: 'Quartzy',
							price: 'Academia: $50/month billed annually, 3 users included',
							job: 'Lab inventory and order requests',
							instead:
								'A freezer map that updates by text and knows which tube went into which experiment.',
						},
						{
							name: 'protocols.io',
							price:
								'Single Workspace: $347.88 per user, annually, before promotions',
							job: 'Private protocols with version history',
							instead:
								'Protocols that point to every sample they touched, and pick up edits from the bench.',
						},
						{
							name: 'ResearchRabbit+',
							price: '$10 per month on the annual plan',
							job: 'Finding and following related papers',
							instead:
								'A short weekly read chosen against your aims, with what it means for your next experiment.',
						},
						{
							name: 'Covidence',
							price: 'Single: $339 USD per year for one review',
							job: 'Screening and extraction for systematic reviews',
							instead:
								'Two-person screening with your own criteria, conflicts and extraction form, reusable on the next review.',
						},
					]}
					keep={[
						'Your lab notebook',
						'Zotero',
						'Overleaf',
						'GitHub',
						'R and Python',
						'PubMed',
						'University purchasing',
					]}
					keepNote="Your notebook stays the official record, your references stay in Zotero and your code stays in its repository. Kody connects them, so a line in one can answer a question about another."
					sources={[
						{
							label: 'GraphPad Prism',
							href: 'https://www.graphpad.com/how-to-buy/',
						},
						{ label: 'Quartzy', href: 'https://www.quartzy.com/pricing' },
						{
							label: 'protocols.io',
							href: 'https://www.protocols.io/plans/academia',
						},
						{
							label: 'ResearchRabbit',
							href: 'https://www.researchrabbit.ai/pricing',
						},
						{
							label: 'Covidence',
							href: 'https://www.covidence.org/pricing/',
						},
					]}
				/>
			</ForSection>

			<ForClose
				slug="researchers"
				title="Start with one figure"
				growth="Ask your agent to carry the same source links into new analyses, figures and grant reports. A reviewer’s question can take you straight back to the original record."
				prompt="Link each point in this figure to the source file, sample ID and analysis script. Let me click through to the originals. Mark missing links instead of guessing."
				requirements="Ask for the figure version, sample key, source files, processing steps and analysis revision. Trace each point through transformations to the original data. Capture file paths, parameters, units and version IDs. Mark aggregates as linked to all contributing samples."
				testCase="Check one known point, one duplicate sample ID and one missing source. Show the full path for the known point and explicit gaps for the others. Preserve originals and do not infer a cause from a correlation."
			/>
		</ForPage>
	)
}

const green = 'light-dark(oklch(0.5 0.12 150), oklch(0.78 0.14 150))'
const slate = 'light-dark(oklch(0.48 0.07 240), oklch(0.78 0.08 235))'
const magenta = 'var(--for-accent)'
const narrow = '@media (max-width: 860px)'

const focusDot = keyframes({ from: { transform: 'scale(2.4)', opacity: 0 } })
const plotCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	overflow: 'visible',
	'& text': {
		fill: colors.text,
		...svgTextCss(14, 18, 23),
	},
	'& .strong': { fontWeight: 600 },
	'& .axis': { fill: 'none', stroke: colors.text, strokeWidth: 1.5 },
	'& .g0': { color: slate },
	'& .g1': { color: magenta },
	'& .g2': { color: green },
	'& [class^="g"] circle': { fill: 'currentColor', fillOpacity: 0.72 },
	'& .mean': { stroke: 'currentColor', strokeWidth: 3 },
	'& .ring': {
		transformBox: 'fill-box',
		transformOrigin: 'center',
		animation: `${focusDot} .42s ease-out`,
		fill: 'none',
		stroke: colors.text,
		strokeWidth: 2,
	},
	'& .leader': {
		fill: 'none',
		stroke: colors.text,
		strokeWidth: 1.5,
		strokeDasharray: '2 5',
		strokeLinecap: 'round',
	},
	'& .near': {
		[narrow]: { display: 'none' },
	},

	'& .bar': { fill: `color-mix(in oklab, ${colors.text} 48%, transparent)` },
	'& .c0': { color: slate },
	'& .c1': { color: magenta },
	'& .c2': { color: green },
	'& .mark': { fill: 'currentColor' },
	'& .big .mark': { stroke: 'var(--for-paper)', strokeWidth: 2 },
	'& .join': { fill: 'none', stroke: 'currentColor', strokeWidth: 2 },
}

const figureCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& figcaption': { color: colors.textMuted, maxWidth: '46rem' },
	'& figcaption strong': { color: colors.text },
}
const plateCss: CSSObject = {
	borderRadius: '.6rem',
	boxShadow: '0 22px 56px -22px #0005',
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.12fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
	padding: `clamp(${spacing.md}, 3vw, ${spacing.xl})`,
	background: colors.surface,
	// Quadrille ruling, like the page of a bound lab notebook.
	backgroundImage:
		'linear-gradient(color-mix(in oklab, oklch(0.6 0.1 150) 13%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in oklab, oklch(0.6 0.1 150) 13%, transparent) 1px, transparent 1px)',
	backgroundSize: '20px 20px',
	[narrow]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const plotSideCss: CSSObject = {
	'@media (min-width:861px) and (min-height:660px)': {
		position: 'sticky',
		top: '12svh',
		alignSelf: 'start',
	},
	display: 'grid',
	alignContent: 'start',
	gap: spacing.lg,
	minWidth: 0,
}
const chooserCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'center',
	gap: spacing.sm,
	'& > span': { fontWeight: 600, marginRight: spacing.xs },
}
const traceSideCss: CSSObject = {
	position: 'relative',
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
	minWidth: 0,
}
const notebookCss: CSSObject = {
	position: 'relative',
	marginTop: `calc(-1 * ${spacing.xl})`,
	'@media (max-width:800px)': { marginTop: `calc(-.5 * ${spacing.lg})` },
}
const finSeatCss: CSSObject = {
	'& svg': {
		borderRadius: '.4rem',
		boxShadow: '0 14px 36px -16px rgb(0 16 10 / .55)',
	},
	position: 'relative',
}
const traceCss: CSSObject = {
	background: colors.surface,
	fontSize: '.95rem',
	'& > div': {
		display: 'grid',
		gridTemplateColumns: '4rem minmax(0, 1fr)',
		gap: spacing.md,
		paddingBlock: spacing.sm,
		borderBottom: '1px solid var(--for-line)',
	},
	'& > div:last-child': { borderBottom: 0, minHeight: '4.6em' },
	'& dt': { color: 'var(--for-accent)', fontWeight: 600 },
	'& code': {
		fontFamily: typography.fontFamilyMono,
		fontSize: '.88rem',
		overflowWrap: 'anywhere',
	},
}

const regrow = keyframes({ from: { transform: 'scaleX(.02)', opacity: 0.4 } })
const finCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	'& text': {
		fill: 'oklch(0.95 0.01 150)',
		fontWeight: 600,
		...svgTextCss(14, 17, 21),
	},
	'& .field': { fill: 'oklch(0.15 0.02 160)' },
	'& .body': { fill: 'oklch(0.36 0.05 155)' },
	'& .pigment': {
		fill: 'none',
		stroke: 'oklch(0.24 0.04 160)',
		strokeWidth: 9,
		strokeLinecap: 'round',
	},
	'& .membrane': { fill: 'oklch(0.7 0.15 150 / .13)' },
	'& .ray': {
		stroke: 'oklch(0.8 0.17 150)',
		strokeWidth: 3.4,
		strokeDasharray: '9 1.6',
		filter: 'drop-shadow(0 0 3px #44ff9377)',
	},
	'& .newMembrane': { fill: 'oklch(0.65 0.22 350 / .2)' },
	'& .newRay': {
		fill: 'none',
		stroke: 'oklch(0.76 0.18 350)',
		strokeWidth: 2,
		strokeDasharray: '7 1.4',
		filter: 'drop-shadow(0 0 3px #ff409b99)',
	},
	'& .regrowth': {
		transformOrigin: `${planeX}px 165px`,
		animation: `${regrow} 1.1s cubic-bezier(.2, .7, .2, 1) backwards`,
	},
	'& .plane': {
		stroke: 'oklch(0.95 0.01 150)',
		strokeWidth: 1.5,
		strokeDasharray: '5 5',
	},
	'& .measure': {
		fill: 'none',
		stroke: 'oklch(0.95 0.01 150)',
		strokeWidth: 1.5,
	},
	'& .scale': { stroke: 'oklch(0.95 0.01 150)', strokeWidth: 5 },
}

const plotsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	'& figure': { display: 'grid', gap: spacing.md },
	'& figcaption': {
		fontFamily: 'var(--font-display)',
		fontSize: '1.2rem',
		fontWeight: 650,
	},
	[narrow]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const reviewCss: CSSObject = {
	borderTop: '1px solid var(--for-line)',
	'& li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
		gap: `${spacing.sm} clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
		paddingBlock: spacing.lg,
		borderBottom: '1px solid var(--for-line)',
		[narrow]: { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
	'& p:first-of-type': { fontWeight: 600, color: 'var(--for-accent)' },
}

const boxCss: CSSObject = {
	display: 'block',
	width: '100%',
	height: 'auto',
	'& text': {
		fill: colors.text,
		fontWeight: 600,
		...svgTextCss(15, 18, 21),
	},
	'& .carton': {
		fill: 'light-dark(oklch(0.985 0.005 130), oklch(0.33 0.02 150))',
		stroke: 'light-dark(oklch(0.7 0.03 140), oklch(0.5 0.03 150))',
		strokeWidth: 2,
	},
	'& .empty': {
		fill: 'light-dark(oklch(0.91 0.012 140), oklch(0.27 0.02 150))',
	},
	'& .r .cap': { fill: 'oklch(0.62 0.1 240)' },
	'& .p .cap': { fill: 'oklch(0.62 0.13 150)' },
	'& .i .cap, & .I .cap': { fill: 'oklch(0.58 0.2 352)' },
	'& .k .cap': { fill: 'oklch(0.62 0.01 150)' },
	'& .insert': { fill: 'oklch(0.96 0.005 130)' },
	'& .k .insert': { fill: 'oklch(0.85 0.012 110)' },
	'& .ink': {
		fill: 'none',
		stroke: 'oklch(0.32 0.04 250)',
		strokeWidth: 1.8,
		strokeLinecap: 'round',
	},
	'& .k .ink': { stroke: 'oklch(0.66 0.02 110)' },
	'& .found': { fill: 'none', stroke: colors.text, strokeWidth: 3 },
}
const freezerCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'center',
	[narrow]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const freezerNotesCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
	'& > div': { display: 'grid', gap: spacing.sm },
	'& h3': { fontSize: '1.4rem', fontWeight: 650, lineHeight: 1.2 },
	'& p': { color: colors.textMuted },
}

const paperCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, .62fr) minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} * 2))`,
	alignItems: 'start',
	[narrow]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const abstractsCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	fontSize: '.95rem',
	lineHeight: 1.4,
	color: colors.textMuted,
	'& ul': { display: 'grid', gap: spacing.md },
	'& > p': { fontWeight: 600 },
}
const protocolCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	'& h3': {
		fontSize: 'clamp(1.5rem, 2.8vw, 2.1rem)',
		fontWeight: 650,
		lineHeight: 1.15,
		letterSpacing: '-0.015em',
	},
}
const stepsCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	marginBlock: spacing.sm,
	fontSize: 'clamp(1.05rem, 1.6vw, 1.2rem)',
	'&&': { paddingLeft: spacing.xl, listStyle: 'decimal' },
	'& li': { paddingLeft: spacing.sm },
	'& li::marker': { fontWeight: 650, color: 'var(--for-accent)' },
	'& del': { color: colors.textMuted, textDecorationThickness: '2px' },
	'& ins': {
		paddingLeft: spacing.xs,
		textDecoration: 'none',
		fontWeight: 650,
		background: `color-mix(in oklab, ${magenta} 14%, transparent)`,
	},
}
const versionCss: CSSObject = { color: colors.textMuted }

const yearCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
	'& li': {
		display: 'grid',
		gridTemplateColumns: 'minmax(0, 1fr) 5.5rem minmax(0, 1.1fr)',
		gap: `${spacing.md} ${spacing.xl}`,
		alignItems: 'center',
		[narrow]: { gridTemplateColumns: 'minmax(0, 1fr)' },
	},
	'& .said': {
		fontFamily: 'var(--font-display)',
		fontSize: 'clamp(1.25rem, 2.2vw, 1.6rem)',
		lineHeight: 1.25,
	},
	'& .where': { color: colors.textMuted, fontSize: '.95rem' },
	'& h3': {
		fontSize: '1.15rem',
		fontWeight: 650,
		color: 'var(--for-accent)',
	},
	'& svg': {
		width: '100%',
		fill: 'none',
		stroke: 'var(--for-accent)',
		strokeWidth: 2,
		[narrow]: { display: 'none' },
	},
}
