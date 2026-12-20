import { css } from '@tokenami/css'

export const [page] = css.compose({
	'--{&_button[data-button]}_font': '1em/1.55 var(--font_body)',
	'--{&_button[data-button]:not([aria-pressed=true]):not(:hover)}_color':
		'var(---business-ink)',
	'---business-ink': '#202c2a',
	'---business-line': '#d7dbd0',
	'---business-green': '#203e33',
	'--background': '#f6f5ee',
	'--color': 'var(---business-ink)',
	'--font': '16px/1.55 var(--font_body)',
	'--{&_:is(button,a):focus-visible}_outline': '3px solid #d86635',
	'--{&_:is(button,a):focus-visible}_outline-offset': '5px',
	'--reduce-motion_{&_*}_transition': 'none',
})()

const container = css.compose({
	'--max-width': '1320px',
	'--margin': 'auto',
	'--padding-inline': 'var(--space_2xl)',
	'--between-760-1000_padding-inline': 'var(--space_xl)',
	'--max-760_padding-inline': 'var(--space_lg)',
})

export const [wrap] = container()

const bar = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--justify-content': 'space-between',
})

const iconRow = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
})

export const [iconLabel] = iconRow()

const iconBox = css.compose({ '--display': 'grid', '--place-items': 'center' })

const link = css.compose({
	'--color': 'var(---business-ink)',
	'--text-decoration': 'none',
})

const heading = css.compose({
	'--font-family': 'var(--font_display), Arial, sans-serif',
	'--margin': 0,
})

const title = css.compose({
	includes: [heading],
	'--font-weight': 'var(--weight_semibold)',
	'--line-height': '1.05',
})

// Navigation and calls to action

export const [nav] = css.compose({
	includes: [bar],
	'--height': '90px',
	'--border-bottom': '1px solid var(---business-line)',
	'--max-760_height': '76px',
})()

export const [brand] = css.compose({
	includes: [link, iconRow],
	'--font': 'var(--weight_bold) 29px var(--font_display)',
	'--max-760_font-size': '25px',
})()

export const [brandLabel] = css.compose({
	'--font': '14px var(--font_body)',
	'--border-left': '1px solid #bac2b6',
	'--padding-left': 'var(--space_md)',
	'--margin-left': 'var(--space_sm)',
	'--max-760_font-size': '12px',
	'--max-760_padding-left': 'var(--space_sm)',
	'--max-760_margin-left': '0',
})()

export const [navLinks] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_xl)',
	'--font-size': '14px',
	'--max-1000_gap': 'var(--space_md)',
})()

export const [navLink] = css.compose({
	includes: [link],
	'--max-760_display': 'none',
})()

// Passing composed styles to the variants keeps the responsive rules in the
// extracted classes, even when more than one link appears on the page.
const [, navAction] = css.compose({
	'--max-760_font-size': '12px',
	'--max-760_padding': 'var(--space_sm) var(--space_md)',
	'--max-760_gap': 'var(--space_sm)',
})()

const [, heroAction] = css.compose({
	'--max-760_padding': 'var(--space_md)',
	'--max-760_gap': 'var(--space_md)',
})()

export const getStarted = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--gap': 'var(--space_lg)',
	'--border': '0',
	'--border-radius': '6px',
	'--background': 'var(---business-green)',
	'--color': 'white',
	'--padding': 'var(--space_md) var(--space_lg)',
	'--font-weight': 'var(--weight_semibold)',
	'--font-size': '14px',
	'--transition': 'background 0.15s, transform 0.15s',
	'--text-decoration': 'none',
	'--hover_background': '#325543',
	'--hover_transform': 'translateY(-1px)',
	variants: { placement: { nav: navAction, hero: heroAction } },
})

export const [arrow] = css.compose({
	'--font-size': '21px',
	'--font-weight': 'var(--weight_normal)',
	'--line-height': '1',
})()

// Hero

export const [hero] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1.15fr 1fr',
	'--align-items': 'center',
	'--gap': 'var(--space_lg) var(--space_xl)',
	'--padding-block':
		'calc(var(--space_2xl) + var(--space_md)) var(--space_2xl)',
	'--min-1500_padding-block':
		'calc(var(--space_2xl) + var(--space_xl) + var(--space_sm)) calc(var(--space_2xl) + var(--space_md))',
	'--between-760-1000_gap': 'var(--space_xl)',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_padding-block': 'var(--space_2xl) var(--space_xl)',
	'--max-760_gap': 'var(--space_lg)',
})()

export const [heroTitle] = css.compose({
	includes: [heading],
	'--font-size': 'clamp(48px, 5.8vw, 76px)',
	'--line-height': '0.99',
	'--letter-spacing': '-4px',
	'--font-weight': 'var(--weight_semibold)',
	'--grid-column': '1',
	'--align-self': 'end',
	'--between-760-1000_font-size': '56px',
	'--between-760-1000_letter-spacing': '-3px',
	'--max-760_font-size': '46px',
	'--max-760_letter-spacing': '-2px',
	'--max-760_max-width': '530px',
})()

export const [heroAccent] = css.compose({ '--color': '#738645' })()

export const [heroCopy] = css.compose({
	'--grid-column': '1',
	'--align-self': 'start',
	'--padding-bottom': 'var(--space_sm)',
	'--max-width': '510px',
	'--max-760_max-width': '490px',
})()

export const [heroDescription] = css.compose({
	'--font-size': '19px',
	'--line-height': '1.6',
	'--color': '#56615a',
	'--max-1000_font-size': '17px',
	'--margin': '0 0 var(--space_lg)',
})()

export const [heroActions] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': 'var(--space_md)',
})()

export const [heroLink] = css.compose({
	includes: [link],
	'--display': 'block',
	'--width': 'fit-content',
	'--margin-top': 'var(--space_md)',
	'--font-size': '14px',
	'--border-bottom': '1px solid #aab3a3',
	'--max-760_display': 'inline-block',
	'--max-760_margin-left': 'var(--space_md)',
	'--max-760_margin-top': '0',
	'--max-760_font-size': '12px',
})()

// Interactive workflow

export const [showcase] = css.compose({
	'--border': '1px solid #c7cebd',
	'--background': '#e7eadc',
	'--border-radius': '13px',
	'--padding': 'var(--space_md)',
	'--box-shadow': '0 18px 45px #263a2210',
	'--max-760_padding': 'var(--space_sm)',
})()

export const [workflowTabs] = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_sm)',
	'--align-items': 'center',
	'--padding-bottom': 'var(--space_md)',
	'--color-primary': 'var(---business-green)',
	'--color-on-primary': 'white',
	'--max-760_gap': '2px',
	'--max-760_padding-bottom': 'var(--space_sm)',
	'--max-760_justify-content': 'space-between',
})()

export const [app] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '235px 1fr',
	'--min-height': '400px',
	'--border': '1px solid #cbd1c6',
	'--border-radius': '8px',
	'--overflow': 'hidden',
	'--background': 'white',
	'--between-760-1000_grid-template-columns': '175px 1fr',
	'--max-760_grid-template-columns': '1fr',
})()

export const [studio] = css.compose({
	'--padding': 'var(--space_lg)',
	'--background': '#f6f7f2',
	'--border-right': '1px solid #e0e3d9',
	'--max-1000_padding': 'var(--space_lg) var(--space_md)',
	'--max-760_display': 'none',
})()

export const [studioBrand] = css.compose({
	includes: [iconRow],
	'--font-size': '14px',
	'--font-weight': 'var(--weight_bold)',
})()

export const [studioIcon] = css.compose({
	includes: [iconBox],
	'--background': '#dfe7d0',
	'--width': '29px',
	'--height': '29px',
	'--border-radius': '7px',
})()

export const [studioLabel] = css.compose({
	'--display': 'block',
	'--color': '#788170',
	'--font-size': '11px',
	'--margin': 'var(--space_xl) 0 var(--space_sm)',
	'--letter-spacing': '0.6px',
	'--text-transform': 'uppercase',
})()

const space = css.compose({
	'--padding': 'var(--space_sm)',
	'--font-size': '13px',
})

export const [studioSpace] = css.compose({
	includes: [space],
	'--color': '#6b7565',
})()

export const [activeSpace] = css.compose({
	includes: [space],
	'--background': '#e4ead8',
	'--color': '#243c29',
	'--border-radius': '5px',
	'--font-weight': 'var(--weight_semibold)',
})()

export const [studioFooter] = css.compose({
	'--border-top': '1px solid #e0e3d9',
	'--margin-top': 'var(--space_xl)',
	'--padding-top': 'var(--space_md)',
	'--font-size': '12px',
	'--color': '#788170',
})()

export const [maintainer] = css.compose({
	'--display': 'block',
	'--color': '#35432e',
	'--font-weight': 'var(--weight_medium)',
	'--margin-top': 'var(--space_sm)',
})()

export const [workspace] = css.compose({ '--min-width': '0' })()

export const [appBar] = css.compose({
	includes: [bar],
	'--height': '58px',
	'--padding': '0 var(--space_lg)',
	'--border-bottom': '1px solid #e9ece4',
	'--font-size': '12px',
	'--color': '#798171',
	'--max-760_padding': '0 var(--space_md)',
	'--max-760_height': '45px',
	'--max-760_font-size': '11px',
})()

export const [workflowName] = css.compose({
	'--color': '#394735',
	'--font-weight': 'var(--weight_medium)',
})()

export const [live] = css.compose({
	includes: [iconRow],
	'--font-size': '11px',
	'--before_content': '""',
	'--before_width': '6px',
	'--before_height': '6px',
	'--before_border-radius': '100%',
	'--before_background': '#5f955c',
})()

export const [workBody] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '0.85fr 1.15fr',
	'--gap': 'var(--space_xl)',
	'--padding': 'var(--space_xl)',
	'--max-1000_gap': 'var(--space_lg)',
	'--max-1000_padding': 'var(--space_lg)',
	'--max-760_grid-template-columns': '1fr',
})()

export const [requestLabel] = css.compose({
	'--font-size': '11px',
	'--color': '#808776',
	'--margin': '0 0 var(--space_md)',
})()

export const [request] = css.compose({
	'--font-size': '20px',
	'--font-family': 'var(--font_display)',
	'--line-height': '1.4',
	'--letter-spacing': '-0.4px',
	'--max-760_font-size': '21px',
	'--margin': 0,
})()

export const [pipeline] = css.compose({
	'--margin-top': 'var(--space_lg)',
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--font-size': '12px',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_margin-top': 'var(--space_md)',
})()

export const [check] = css.compose({
	includes: [iconBox],
	'--font-size': '11px',
	'--width': '19px',
	'--height': '19px',
	'--border-radius': '50%',
	'--background': '#edf3e5',
	'--color': '#477349',
})()

export const [trigger] = css.compose({
	'--font-size': '11px',
	'--color': '#757d6b',
	'--border-top': '1px solid #e4e8de',
	'--padding-top': 'var(--space_md)',
	'--margin': 'var(--space_lg) 0 0',
	'--max-760_margin-top': 'var(--space_md)',
})()

export const [output] = css.compose({
	'--border': '1px solid #dfe4d7',
	'--border-radius': '8px',
	'--overflow': 'hidden',
	'--box-shadow': '0 5px 18px #2d412409',
	'--min-width': '0',
})()

export const [outputBar] = css.compose({
	includes: [bar],
	'--background': '#f6f8f0',
	'--padding': 'var(--space_sm) var(--space_md)',
	'--font-size': '11px',
	'--color': '#6b7760',
})()

export const [modeTabs] = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_xs)',
})()

export const [modeButton] = css.compose({
	'--font': '11px/1.55 var(--font_body)',
	'--cursor': 'pointer',
	'--padding': 'var(--space_xs) var(--space_sm)',
	'--background': 'transparent',
	'--border': '0',
	'--border-radius': '4px',
	'--color': '#738168',
	'--pressed_background': 'white',
	'--pressed_box-shadow': '0 1px 4px #17240a19',
	'--pressed_color': '#233b2a',
})()

export const [outputContent] = css.compose({
	'--padding': 'var(--space_lg)',
	'--max-760_min-height': '225px',
})()

export const [outputTitle] = css.compose({
	includes: [title],
	'--font-size': '20px',
	'--letter-spacing': '-0.6px',
})()

export const [outputSubtitle] = css.compose({
	'--font-size': '11px',
	'--color': '#7a8174',
	'--margin': 'var(--space_xs) 0 var(--space_md)',
})()

export const [dataRow] = css.compose({
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
	'--font-size': '12px',
	'--padding': 'var(--space_sm) 0',
	'--border-top': '1px solid #e9ece3',
})()

export const [rowStatus] = css.compose({ '--white-space': 'nowrap' })()

export const [outputFoot] = css.compose({
	'--font-size': '11px',
	'--color': '#537045',
	'--background': '#eef4e5',
	'--padding': 'var(--space_sm) var(--space_md)',
	'--border-radius': '4px',
	'--margin': 'var(--space_md) 0 0',
})()

export const [agentPrompt] = css.compose({
	'--font-size': '12px',
	'--background': '#f0f2e9',
	'--padding': 'var(--space_md)',
	'--border-radius': '5px',
	'--margin': '0 0 var(--space_md)',
})()

export const [agentTool] = css.compose({
	'--font': '10px/1.6 monospace',
	'--color': '#69765e',
	'--overflow-wrap': 'anywhere',
	'--margin': '0 0 var(--space_sm)',
})()

export const [agentResult] = css.compose({
	'--font-size': '14px',
	'--line-height': '1.7',
	'--margin': 0,
})()

export const [demoCaption] = css.compose({
	'--font-size': '12px',
	'--color': '#74806a',
	'--margin': 'var(--space_md) 0 0',
	'--text-align': 'right',
	'--max-760_font-size': '10px',
	'--max-760_margin-top': 'var(--space_sm)',
})()

export const [capabilities] = css.compose({
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_lg)',
	'--padding': 'var(--space_xl) var(--space_md)',
	'--border-bottom': '1px solid var(---business-line)',
	'--font-size': '13px',
	'--color': '#63705e',
	'--max-1000_font-size': '11px',
	'--max-760_display': 'grid',
	'--max-760_grid-template-columns': '1fr 1fr',
	'--max-760_padding': 'var(--space_lg) 0',
	'--max-760_gap': 'var(--space_md)',
})()

export const [capabilityIcon] = css.compose({
	'--font-size': '17px',
	'--color': '#7c8d60',
	'--font-weight': 'var(--weight_normal)',
})()

// Shared packages, client ownership and getting started

const sectionGrid = css.compose({
	'--display': 'grid',
	'--between-760-1000_gap': 'var(--space_2xl)',
	'--max-760_grid-template-columns': '1fr',
	'--max-760_gap': 'var(--space_xl)',
})

const centeredSection = css.compose({
	includes: [sectionGrid],
	'--align-items': 'center',
	'--gap': 'calc(2 * var(--space_2xl) + var(--space_sm))',
	'--max-760_padding-block': 'calc(var(--space_2xl) + var(--space_md))',
})

const sectionTitleBase = css.compose({
	includes: [title],
	'--font-size': 'clamp(36px, 4vw, 54px)',
	'--letter-spacing': '-2px',
})

export const [sectionTitle] = sectionTitleBase()

const bodyCopy = css.compose({
	'--font-size': '18px',
	'--margin': 'var(--space_lg) 0 0',
	'--max-760_font-size': '16px',
})

const sectionCopy = css.compose({
	includes: [bodyCopy],
	'--line-height': '1.7',
	'--max-width': '420px',
})

export const [reuse] = css.compose({
	includes: [centeredSection],
	'--grid-template-columns': '1fr 1.08fr',
	'--padding-block': 'calc(2 * var(--space_2xl) + var(--space_lg))',
})()

export const [reuseCopy] = css.compose({
	includes: [sectionCopy],
	'--color': '#66715f',
})()

export const [reuseLink] = css.compose({
	includes: [link],
	'--display': 'inline-block',
	'--font-size': '14px',
	'--border-bottom': '1px solid #829471',
	'--margin-top': 'var(--space_lg)',
})()

export const [library] = css.compose({
	'--background': '#e9ecdf',
	'--border': '1px solid #d9dfce',
	'--border-radius': '12px',
	'--padding': 'var(--space_xl)',
	'--max-760_padding': 'var(--space_lg)',
})()

export const [packageCard] = css.compose({
	'--background': 'white',
	'--border': '1px solid #d5ddc8',
	'--padding': 'var(--space_lg)',
	'--border-radius': '7px',
	'--display': 'flex',
	'--gap': 'var(--space_md)',
	'--align-items': 'center',
	'--box-shadow': '0 5px 12px #2f452609',
})()

export const [packageIcon] = css.compose({
	includes: [iconBox],
	'--width': '42px',
	'--height': '44px',
	'--background': '#e6eed7',
	'--border-radius': '6px',
	'--font': '24px var(--font_display)',
	'--color': '#637c44',
})()

export const [packageName] = css.compose({
	'--display': 'block',
	'--font-size': '15px',
})()

export const [packageSource] = css.compose({
	'--color': '#89927e',
	'--font-size': '12px',
})()

export const [branches] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'var(--space_md)',
	'--margin-top': 'var(--space_xl)',
	'--position': 'relative',
	'--before_content': '""',
	'--before_position': 'absolute',
	'--before_left': '25%',
	'--before_right': '25%',
	'--before_top': '-20px',
	'--before_border-top': '1px solid #a9b899',
	'--before_height': '20px',
	'--before_border-left': '1px solid #a9b899',
	'--before_border-right': '1px solid #a9b899',
	'--after_content': '""',
	'--after_position': 'absolute',
	'--after_height': '15px',
	'--after_top': '-35px',
	'--after_left': '50%',
	'--after_border-left': '1px solid #a9b899',
})()

export const [client] = css.compose({
	'--background': '#f9faf5',
	'--padding': 'var(--space_md)',
	'--border': '1px solid #d2dcc5',
	'--border-radius': '6px',
	'--font-size': '12px',
})()

export const [clientName] = css.compose({
	'--display': 'block',
	'--font-size': '14px',
	'--margin-bottom': 'var(--space_md)',
})()

export const [clientDetail] = css.compose({
	'--color': '#7b876d',
	'--font-size': '11px',
	'--margin': 'var(--space_sm) 0 0',
})()

export const [clientTag] = css.compose({
	'--display': 'inline-block',
	'--background': '#e8eedf',
	'--padding': 'var(--space_xs) var(--space_sm)',
	'--border-radius': '4px',
	'--margin-top': 'var(--space_md)',
	'--font-size': '10px',
	'--color': '#5b7446',
})()

export const [libraryNote] = css.compose({
	'--font-size': '12px',
	'--color': '#76836a',
	'--text-align': 'center',
	'--margin': 'var(--space_md) 0 0',
})()

export const [ownership] = css.compose({
	'--background': 'var(---business-green)',
	'--color': '#f7f9ee',
	'--padding-block':
		'calc(var(--space_2xl) + var(--space_xl) + var(--space_sm))',
	'--max-760_padding-block': 'calc(var(--space_2xl) + var(--space_md))',
})()

export const [ownershipGrid] = css.compose({
	includes: [container, sectionGrid],
	'--grid-template-columns': '1fr 1.1fr',
	'--gap': 'calc(var(--space_2xl) + var(--space_xl) + var(--space_sm))',
	'--align-items': 'start',
})()

export const [ownershipTitle] = css.compose({
	includes: [sectionTitleBase],
	'--max-width': '430px',
})()

export const [ownershipCopy] = css.compose({
	includes: [sectionCopy],
	'--color': '#b5c7b8',
})()

export const [access] = css.compose({
	'--border': '1px solid #526c56',
	'--border-radius': '9px',
	'--overflow': 'hidden',
})()

const accessRow = css.compose({
	'--padding': 'var(--space_md) var(--space_lg)',
	'--max-760_padding': 'var(--space_md)',
})

export const [accessTitle] = css.compose({
	includes: [bar, accessRow],
	'--font-size': '14px',
	'--background': '#2a493b',
})()

export const [accessLabel] = css.compose({
	'--font-size': '11px',
	'--color': '#bbcfb6',
})()

export const [person] = css.compose({
	includes: [accessRow],
	'--display': 'grid',
	'--grid-template-columns': '32px 1fr auto',
	'--align-items': 'center',
	'--gap': 'var(--space_md)',
	'--border-top': '1px solid #45604b',
	'--font-size': '13px',
})()

export const [avatar] = css.compose({
	includes: [iconBox],
	'--background': '#62764f',
	'--color': '#f4f8e5',
	'--border-radius': '50%',
	'--height': '30px',
	'--font-size': '11px',
})()

export const [affiliation] = css.compose({
	'--display': 'block',
	'--color': '#a5bda6',
	'--font-size': '11px',
})()

export const [role] = css.compose({
	'--font-size': '11px',
	'--color': '#d6e6c8',
	'--border': '1px solid #6a805c',
	'--border-radius': '4px',
	'--padding': 'var(--space_xs) var(--space_sm)',
	'--max-760_font-size': '10px',
})()

export const [ownershipNotes] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'var(--space_xl)',
	'--margin-top': 'var(--space_xl)',
	'--max-760_gap': 'var(--space_lg)',
})()

export const [noteTitle] = css.compose({
	includes: [heading],
	'--line-height': '1.2',
	'--font-size': '17px',
	'--letter-spacing': '0',
})()

export const [noteCopy] = css.compose({
	'--font-size': '13px',
	'--color': '#b5c7b8',
	'--margin': 'var(--space_sm) 0 0',
})()

export const [offer] = css.compose({
	includes: [centeredSection],
	'--grid-template-columns': '1.2fr 1fr',
	'--padding-block': 'calc(2 * var(--space_2xl) + var(--space_sm))',
})()

export const [offerCopy] = css.compose({
	includes: [bodyCopy],
	'--color': '#65705f',
	'--max-width': '450px',
})()

export const [offerCard] = css.compose({
	'--border-left': '1px solid #c8d2bb',
	'--padding-left': 'var(--space_2xl)',
	'--max-760_padding-left': '0',
	'--max-760_border-left': '0',
})()

export const [offerTitle] = css.compose({
	includes: [heading],
	'--font-size': '24px',
	'--line-height': '1.2',
	'--letter-spacing': '-0.6px',
})()

export const [offerSteps] = css.compose({
	'--padding': '0',
	'--list-style': 'none',
	'--margin': 'var(--space_lg) 0 var(--space_xl)',
	'--color': '#64705b',
	'--font-size': '15px',
})()

export const [offerStep] = css.compose({
	'--padding': 'var(--space_sm) 0',
	'--border-bottom': '1px solid #dee2d5',
	'--before_content': '"✓"',
	'--before_margin-right': 'var(--space_md)',
	'--before_color': '#698647',
})()
