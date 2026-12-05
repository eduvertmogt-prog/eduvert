/**
 * Colour maths for the publishing checks (WCAG 2.2 contrast). Pure functions, no browser APIs, so they are unit tested.
 */

export interface RGBA {
  r: number
  g: number
  b: number
  a: number
}

export const WHITE: RGBA = { r: 255, g: 255, b: 255, a: 1 }

/** Parses the colours browsers report in computed styles: rgb(), rgba(), and the modern space-separated forms. */
export function parseColor(css: string | null | undefined): RGBA | null {
  if (!css) return null
  const value = css.trim().toLowerCase()
  if (value === "transparent") return { r: 0, g: 0, b: 0, a: 0 }
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(value)
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split("").map((c) => c + c).join("") : hex[1]
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: 1 }
  }
  // Browsers report colours made with color-mix() (and some others) as color(srgb r g b / a), channels from 0 to 1.
  const srgb = /^color\(srgb\s+([\d.e-]+)\s+([\d.e-]+)\s+([\d.e-]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/.exec(value)
  if (srgb) {
    const alpha = srgb[4] === undefined ? 1 : srgb[4].endsWith("%") ? Number(srgb[4].slice(0, -1)) / 100 : Number(srgb[4])
    const ch = (v: string) => Math.max(0, Math.min(255, Number(v) * 255))
    return { r: ch(srgb[1]), g: ch(srgb[2]), b: ch(srgb[3]), a: Math.max(0, Math.min(1, alpha)) }
  }
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(value)
  if (!m) return null
  const alpha = m[4] === undefined ? 1 : m[4].endsWith("%") ? Number(m[4].slice(0, -1)) / 100 : Number(m[4])
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: Math.max(0, Math.min(1, alpha)) }
}

/** `top` painted over an opaque `bottom`. */
export function over(top: RGBA, bottom: RGBA): RGBA {
  const a = top.a
  return { r: top.r * a + bottom.r * (1 - a), g: top.g * a + bottom.g * (1 - a), b: top.b * a + bottom.b * (1 - a), a: 1 }
}

const channel = (c: number) => {
  const s = c / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}
export const luminance = (c: RGBA) => 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b)

/** WCAG contrast ratio, 1 to 21. Both colours must be opaque (composite first). */
export function contrast(a: RGBA, b: RGBA) {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** WCAG 2.2 AA: 3:1 for large text (24px, or 18.66px bold), 4.5:1 otherwise. */
export function requiredContrast(fontSizePx: number, fontWeight: number) {
  return fontSizePx >= 24 || (fontSizePx >= 18.66 && fontWeight >= 700) ? 3 : 4.5
}

/** Colour stops of a CSS gradient as computed by the browser ("linear-gradient(rgb(…) 0%, rgba(…) 100%)"). */
export function gradientColors(css: string): RGBA[] {
  return (css.match(/rgba?\([^)]+\)/g) ?? []).map((c) => parseColor(c)).filter((c): c is RGBA => Boolean(c))
}

/** A low percentile of a list of ratios: the "worst reasonable" spot behind the text, ignoring single stray pixels. */
export function lowPercentile(values: number[], p = 0.1) {
  if (!values.length) return NaN
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]
}

export const hex = (c: RGBA) => `#${[c.r, c.g, c.b].map((n) => Math.round(n).toString(16).padStart(2, "0")).join("")}`
