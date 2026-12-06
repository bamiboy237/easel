import greekItalic from '@fontsource-variable/source-serif-4/files/source-serif-4-greek-standard-italic.woff2?url'
import greek from '@fontsource-variable/source-serif-4/files/source-serif-4-greek-standard-normal.woff2?url'
import latinExtItalic from '@fontsource-variable/source-serif-4/files/source-serif-4-latin-ext-standard-italic.woff2?url'
import latinExt from '@fontsource-variable/source-serif-4/files/source-serif-4-latin-ext-standard-normal.woff2?url'
import latinItalic from '@fontsource-variable/source-serif-4/files/source-serif-4-latin-standard-italic.woff2?url'
import latin from '@fontsource-variable/source-serif-4/files/source-serif-4-latin-standard-normal.woff2?url'
import { DEFAULT_THEME, TLDefaultColor, TLFontFace, TLTheme, TLThemeColors, TLThemeFont } from 'tldraw'

// Precision monochrome canvas and Geist accent, following DESIGN.md.
export const PAPER = '#FAFAFA'
const SHEET = '#FFFFFF'
const INK = '#171717'
const RULE = '#EAEAEA'
export const CLAY = '#D97706'
// Interactive blue accent from Vercel's design system, shared with controls and focus rings.
const ACCENT = '#0072F5'

/**
 * Ink tones for each palette color. Hues keep clear semantic separation on
 * bright #FAFAFA / #FFFFFF surfaces while staying disciplined and readable.
 */
const INKS = {
	black: INK,
	grey: '#666666',
	'light-violet': '#9333EA',
	violet: '#7820BC',
	blue: '#0062D1',
	'light-blue': '#0072F5',
	yellow: '#B45309',
	orange: CLAY,
	green: '#398E4A',
	'light-green': '#45A557',
	'light-red': '#FF5B4F',
	red: '#E5484D',
	white: SHEET,
} as const

/**
 * Clean light tint fills and note washes matched to the monochrome #FAFAFA canvas.
 */
const WASHES: Record<keyof typeof INKS, { tint: string; note: string }> = {
	black: { tint: '#EBEBEB', note: '#F7EEB8' },
	grey: { tint: '#F2F2F2', note: '#EAEAEA' },
	'light-violet': { tint: '#F3E8FF', note: '#EAD8FD' },
	violet: { tint: '#ECE0F8', note: '#DFCDF2' },
	blue: { tint: '#E6F0FC', note: '#D5E7FA' },
	'light-blue': { tint: '#E8F3FF', note: '#D6EBFF' },
	yellow: { tint: '#FEF3C7', note: '#FDE68A' },
	orange: { tint: '#FFEDD5', note: '#FED7AA' },
	green: { tint: '#E6F4EA', note: '#D3ECD9' },
	'light-green': { tint: '#EAF7ED', note: '#D8F1DE' },
	'light-red': { tint: '#FFE7E5', note: '#FFD2CE' },
	red: { tint: '#FDE8E8', note: '#FAD2D2' },
	white: { tint: SHEET, note: SHEET },
}

function mix(color: string, base: string, amountOfBase: number) {
	const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
	const a = channels(color)
	const b = channels(base)
	const mixed = a.map((value, i) => Math.round(value * (1 - amountOfBase) + b[i] * amountOfBase))
	return `#${mixed.map((value) => value.toString(16).padStart(2, '0')).join('')}`
}

function inkColor(ink: string, wash: { tint: string; note: string }): TLDefaultColor {
	return {
		solid: ink,
		fill: ink,
		linedFill: mix(ink, PAPER, 0.25),
		semi: wash.tint,
		pattern: mix(ink, PAPER, 0.35),
		frameHeadingStroke: mix(ink, RULE, 0.7),
		frameHeadingFill: SHEET,
		frameStroke: mix(ink, RULE, 0.7),
		frameFill: SHEET,
		frameText: mix(INK, PAPER, 0.2),
		noteFill: wash.note,
		noteText: INK,
		highlightSrgb: mix(ink, '#FDE68A', 0.55),
		highlightP3: mix(ink, '#FDE68A', 0.55),
	}
}

const paperLight: TLThemeColors = {
	...DEFAULT_THEME.colors.light,
	text: INK,
	background: PAPER,
	negativeSpace: PAPER,
	solid: SHEET,
	cursor: INK,
	noteBorder: RULE,
	snap: ACCENT,
	selectionStroke: ACCENT,
	selectionFill: 'rgba(0, 114, 245, 0.1)',
	brushFill: 'rgba(0, 0, 0, 0.04)',
	brushStroke: 'rgba(0, 0, 0, 0.25)',
	selectedContrast: SHEET,
	laser: ACCENT,
	...(Object.fromEntries(
		Object.entries(INKS).map(([name, ink]) => [
			name,
			inkColor(ink, WASHES[name as keyof typeof INKS]),
		])
	) as Record<keyof typeof INKS, TLDefaultColor>),
}

/**
 * Source Serif 4, a variable font with optical sizes, so the same face reads well in
 * an 18 px note and a 44 px title. tldraw font faces take no unicode-range, so each
 * subset is its own family and the font stack falls back glyph by glyph; physics
 * boards need the Greek subset for θ, ω, and Δ.
 */
function serifFaces(family: string, normal: string, italic: string): TLFontFace[] {
	return [
		{ family, src: { url: normal, format: 'woff2' }, weight: '200 900', style: 'normal' },
		{ family, src: { url: italic, format: 'woff2' }, weight: '200 900', style: 'italic' },
	]
}

const serif: TLThemeFont = {
	// The web subsets leave out subscripts and math symbols, so those fall back to a
	// system serif made for scientific text.
	fontFamily:
		"'easel_serif', 'easel_serif_ext', 'easel_serif_greek', 'STIX Two Text', STIXGeneral, 'Cambria Math', 'Times New Roman', serif",
	faces: [
		...serifFaces('easel_serif', latin, latinItalic),
		...serifFaces('easel_serif_ext', latinExt, latinExtItalic),
		...serifFaces('easel_serif_greek', greek, greekItalic),
	],
	icon: DEFAULT_THEME.fonts.serif.icon,
}

export const paperTheme: TLTheme = {
	...DEFAULT_THEME,
	fonts: { ...DEFAULT_THEME.fonts, serif },
	colors: {
		light: paperLight,
		dark: DEFAULT_THEME.colors.dark,
	},
}
