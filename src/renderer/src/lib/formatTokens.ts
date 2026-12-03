/** 21500 → "21.5K", 200000 → "200K", 1000000 → "1M". */
export function fmtTokens(n: number): string {
  if (n >= 1_000_000) {
    const m = n / 1_000_000
    return `${m % 1 === 0 ? m : m.toFixed(1)}M`
  }
  if (n >= 1000) {
    const k = n / 1000
    return `${k % 1 === 0 || k >= 100 ? Math.round(k) : k.toFixed(1)}K`
  }
  return String(n)
}

/** The CLI's own labels back to tokens: "16.9k" → 16900, "1m" → 1000000. Null when it isn't one. */
export function parseTokens(label: string | undefined): number | null {
  const m = /^(\d+(?:\.\d+)?)([kmb]?)$/i.exec(label?.trim() ?? '')
  if (!m) return null
  return Math.round(Number(m[1]) * { '': 1, k: 1e3, m: 1e6, b: 1e9 }[m[2].toLowerCase() as '' | 'k' | 'm' | 'b'])
}
