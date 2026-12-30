import { Font, StyleSheet } from '@react-pdf/renderer'

// Look of the system's PDF reports: colors, font and the text sizes. Import this (through
// pdf-components) from any document, so the font is registered before rendering.

const inter = (weight: number) => require.resolve(`@fontsource/inter/files/inter-latin-${weight}-normal.woff`)
const mono  = (weight: number) => require.resolve(`@fontsource/jetbrains-mono/files/jetbrains-mono-latin-${weight}-normal.woff`)

Font.register({
  family: 'Inter',
  fonts:  [400, 500, 600, 700].map(fontWeight => ({ src: inter(fontWeight), fontWeight })),
})
Font.register({
  family: 'JetBrains Mono',
  fonts:  [400, 600].map(fontWeight => ({ src: mono(fontWeight), fontWeight })),
})
// words are never split: line names and codes read badly hyphenated
Font.registerHyphenationCallback(word => [word])

export const colors = {
  ink:     '#18212f',
  muted:   '#667085',
  line:    '#dfe3ea',
  surface: '#f5f7fa',
  accent:  '#1f5fae',
  warning: '#9a5b00',
  warningSurface: '#fdf1dc',
  danger:  '#b42318',
  dangerSurface:  '#fde8e6',
  // chart series
  previous: '#c9ced6',
  supply:  '#a9c5e8',
  demand:  '#d9731a',
}

export const PAGE_MARGIN = 36

export const base = StyleSheet.create({
  page:    { fontFamily: 'Inter', fontSize: 8.5, color: colors.ink, paddingTop: PAGE_MARGIN, paddingHorizontal: PAGE_MARGIN, paddingBottom: PAGE_MARGIN + 18 },
  // figures and times in tables, so digits line up from row to row; a touch smaller, as it runs wider
  mono:    { fontFamily: 'JetBrains Mono', fontSize: 8 },
  caption: { fontSize: 7, color: colors.muted },
})
