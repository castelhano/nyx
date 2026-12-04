// nyx's formats for what a crew source brings (docs/integrations/globus/employee-sync.md,
// "Normalization"). Applied to new records only; existing ones are never compared or rewritten.

const PARTICLES = new Set(['da', 'de', 'do', 'das', 'dos', 'e'])

// no accents, single spaces, title case, particles in lower case past the first word:
// "JOÃO DA SILVA" → "Joao da Silva"; capitalizes after "-" and "'" too ("D'Avila")
export function normalizeName(raw: string): string {
  return raw
    .normalize('NFD').replace(/\p{M}/gu, '')
    .trim().replace(/\s+/g, ' ')
    .toLowerCase()
    .split(' ')
    .map((w, i) => (i > 0 && PARTICLES.has(w) ? w : w.replace(/(^|[-'])(\p{L})/gu, (_, sep: string, c: string) => sep + c.toUpperCase())))
    .join(' ')
}

// first and last name, skipping particles: "Luiz Fernando Dias dos Santos" → "Luiz Santos"
export function preferredNameOf(fullName: string): string {
  const words = fullName.split(' ').filter(w => !PARTICLES.has(w))
  return words.length > 1 ? `${words[0]} ${words[words.length - 1]}` : fullName
}

// 11 digits → 000.000.000-00; null when it isn't a CPF
export function maskCpf(raw: string | null | undefined): string | null {
  const digits = (raw ?? '').replace(/\D/g, '')
  if (!digits || digits.length > 11) return null
  const d = digits.padStart(11, '0')
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`
}
