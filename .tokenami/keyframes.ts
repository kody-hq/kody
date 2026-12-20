export const keyframes = {
	'kody-diagram-reveal-https': {
		'0%, 20%': { opacity: 0.28 },
		'24%, 100%': { opacity: 1 },
	},
	'kody-diagram-reveal-host': {
		'0%, 26%': { opacity: 0.28 },
		'30%, 100%': { opacity: 1 },
	},
	'kody-diagram-reveal-fill': {
		'0%, 32%': { opacity: 0.28 },
		'36%, 100%': { opacity: 1 },
	},
	'kody-diagram-reveal-service': {
		'0%, 50%': { opacity: 0.28 },
		'54%, 100%': { opacity: 1 },
	},
	'kody-diagram-reveal-echo': {
		'0%, 66%': { opacity: 0.28 },
		'70%, 100%': { opacity: 1 },
	},
	'kody-diagram-reveal-reply': {
		'0%, 74%': { opacity: 0.28 },
		'78%, 100%': { opacity: 1 },
	},
	'kody-diagram-travel-to-gateway': {
		'0%, 8%': { opacity: 0, left: '0%', top: '50%' },
		'9.5%': { opacity: 1, left: '0%', top: '50%' },
		'18%': { opacity: 1, left: '100%', top: '50%' },
		'19.5%, 100%': { opacity: 0, left: '100%', top: '50%' },
	},
	'kody-diagram-travel-to-service': {
		'0%, 38%': { opacity: 0, left: '0%', top: '50%' },
		'39.5%': { opacity: 1, left: '0%', top: '50%' },
		'48%': { opacity: 1, left: '100%', top: '50%' },
		'49.5%, 100%': { opacity: 0, left: '100%', top: '50%' },
	},
	'kody-diagram-travel-to-gateway-y': {
		'0%, 8%': { opacity: 0, top: '0%', left: '50%' },
		'9.5%': { opacity: 1, top: '0%', left: '50%' },
		'18%': { opacity: 1, top: '100%', left: '50%' },
		'19.5%, 100%': { opacity: 0, top: '100%', left: '50%' },
	},
	'kody-diagram-travel-to-service-y': {
		'0%, 38%': { opacity: 0, top: '0%', left: '50%' },
		'39.5%': { opacity: 1, top: '0%', left: '50%' },
		'48%': { opacity: 1, top: '100%', left: '50%' },
		'49.5%, 100%': { opacity: 0, top: '100%', left: '50%' },
	},
	'prop-in': {
		from: { opacity: 0 },
		to: { opacity: 1 },
	},
	'prop-drift': {
		from: { translate: '0 0' },
		to: { translate: '0 var(---amt, -9px)' },
	},
	'prop-drift-tilt': {
		from: { translate: '0 0', rotate: '0deg' },
		to: { translate: '0 var(---amt, -9px)', rotate: '2deg' },
	},
	'comment-toolbar-enter': {
		from: { opacity: 0, transform: 'translateY(3px)' },
		to: { opacity: 1, transform: 'translateY(0)' },
	},
	'kody-email-delivery-spin': {
		to: { transform: 'rotate(360deg)' },
	},
	'onboarding-confetti-burst': {
		'0%': { opacity: 1, transform: 'translate(0, 0) scale(1)' },
		'100%': {
			opacity: 0,
			transform: 'translate(var(---confetti-x), var(---confetti-y)) scale(0.5)',
		},
	},
	'lantern-breathe': {
		from: { opacity: 0.55 },
		to: { opacity: 1 },
	},
	'inline-spinner-spin': {
		to: { transform: 'rotate(360deg)' },
	},
	'record-highlight': {
		from: { backgroundColor: 'var(--color_primary-soft-strong)' },
		to: { backgroundColor: 'var(--color_primary-softest)' },
	},
	'install-drop': {
		'0%': { transform: 'translateY(0) scale(1)' },
		'45%': { transform: 'translateY(-10px) scale(1.04)' },
		'80%': { transform: 'translateY(34px) scale(0.62)' },
		'100%': { transform: 'translateY(30px) scale(0.66)' },
	},
	'install-settle': {
		'0%': { transform: 'scaleX(1)' },
		'70%': { transform: 'scaleX(1)' },
		'85%': { transform: 'scaleX(1.08)' },
		'100%': { transform: 'scaleX(1)' },
	},
	'install-bob': {
		'0%, 100%': { transform: 'translateY(0)' },
		'50%': { transform: 'translateY(-4px)' },
	},
}
