// The name rule of the Globus sync: no accents, single spaces, title case, Portuguese particles in
// lower case (except as the first word). Capitalizes after "-" and "'" too ("D'Avila").
const PARTICLES = new Set(['da', 'de', 'do', 'das', 'dos', 'e'])

export function normalizeName(raw) {
  return raw
    .normalize('NFD').replace(/\p{M}/gu, '')
    .trim().replace(/\s+/g, ' ')
    .toLowerCase()
    .split(' ')
    .map((w, i) => (i > 0 && PARTICLES.has(w) ? w : w.replace(/(^|[-'])(\p{L})/gu, (_, sep, c) => sep + c.toUpperCase())))
    .join(' ')
}
