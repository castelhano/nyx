// Shared helpers for one-off maintenance scripts that go through nyx's HTTP API, so the same
// script runs against dev and production.
//   NYX_API    base URL, e.g. http://localhost:3000/api or https://rafaelplan.local/api
//   NYX_TOKEN  admin JWT
// Production uses a local CA: run with NODE_EXTRA_CA_CERTS=~/Downloads/nyx-ca.crt

const API   = process.env.NYX_API?.replace(/\/$/, '')
const TOKEN = process.env.NYX_TOKEN
if (!API || !TOKEN) {
  console.error('Set NYX_API and NYX_TOKEN')
  process.exit(1)
}

export const APPLY = process.argv.includes('--apply')

export async function api(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body:    body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text}`)
  return text ? JSON.parse(text) : null
}

// a whole list endpoint; aborts if the API returned fewer rows than it counted
export async function listAll(path) {
  const sep = path.includes('?') ? '&' : '?'
  const { data, total } = await api('GET', `${path}${sep}pageSize=10000`)
  if (data.length !== total) throw new Error(`${path}: got ${data.length} of ${total}`)
  return data
}

export const day = v => (v ? String(v).slice(0, 10) : null)

// "--exclude 30037,30101" → Set of employee codes
export function excludedCodes() {
  const i = process.argv.indexOf('--exclude')
  return new Set(i > 0 ? process.argv[i + 1].split(',').map(s => s.trim()).filter(Boolean) : [])
}
