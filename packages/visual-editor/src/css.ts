import type { Geometry, LookStyle, PageDoc, SiteRules } from "./schema"

/**
 * Turns a validated page document into CSS. Same file in both sites; runs on the server (published and draft pages)
 * and in the editor (live changes), so what staff see while editing is exactly what visitors get.
 *
 * - Rules target `[data-ve="<id>"]` and use !important so they win over the site's utility classes and stylesheets,
 *   which differ between the two sites.
 * - Moves use the CSS `translate` property, never `transform`: GSAP animates `transform` on many of these elements,
 *   and the two combine instead of overwriting each other, so scroll animations keep running on a moved element.
 * - Opacity and transform are never written, so animation states stay under the animation code's control.
 * - Values were validated against allow-lists (schema.ts), so nothing here can inject CSS.
 */

export interface CssRules extends SiteRules {
  /** Widest viewport that counts as mobile, in px. */
  mobileMax: number
}

const px = (value: number) => `${value}px`

function lookDeclarations(look: LookStyle, site: CssRules): string[] {
  const out: string[] = []
  const add = (property: string, value: string) => out.push(`${property}:${value} !important`)
  if (look.fontFamily) add("font-family", site.fonts[look.fontFamily])
  if (look.fontSize !== undefined) add("font-size", px(look.fontSize))
  if (look.fontWeight !== undefined) add("font-weight", String(look.fontWeight))
  if (look.fontStyle) add("font-style", look.fontStyle)
  if (look.lineHeight !== undefined) add("line-height", String(look.lineHeight))
  if (look.letterSpacing !== undefined) add("letter-spacing", px(look.letterSpacing))
  if (look.textAlign) add("text-align", look.textAlign)
  if (look.color) {
    add("color", look.color)
    // Some designs paint text with a gradient or a stroke; a chosen colour must still show.
    add("-webkit-text-fill-color", look.color)
  }
  if (look.backgroundColor) add("background-color", look.backgroundColor)
  if (look.backgroundImage) {
    add("background-image", `url("${look.backgroundImage}")`)
    add("background-size", "cover")
    add("background-position", "center")
  }
  if (look.borderStyle) add("border-style", look.borderStyle)
  if (look.borderWidth !== undefined) {
    add("border-width", px(look.borderWidth))
    if (!look.borderStyle) add("border-style", "solid")
  }
  if (look.borderColor) add("border-color", look.borderColor)
  // Backgrounds and images follow the radius on their own. No overflow:hidden: it would clip content that coded
  // animations move outside the box.
  if (look.borderRadius !== undefined) add("border-radius", px(look.borderRadius))
  for (const side of ["Top", "Right", "Bottom", "Left"] as const) {
    const padding = look[`padding${side}`]
    if (padding !== undefined) add(`padding-${side.toLowerCase()}`, px(padding))
    const margin = look[`margin${side}`]
    if (margin !== undefined) add(`margin-${side.toLowerCase()}`, px(margin))
  }
  if (look.objectFit) add("object-fit", look.objectFit)
  return out
}

function geometryDeclarations(geo: Geometry): string[] {
  const out: string[] = []
  const add = (property: string, value: string) => out.push(`${property}:${value} !important`)
  if (geo.hidden) {
    add("display", "none")
    return out
  }
  if (geo.display) add("display", geo.display)
  if (geo.x !== undefined || geo.y !== undefined) add("translate", `${px(geo.x ?? 0)} ${px(geo.y ?? 0)}`)
  if (geo.width !== undefined) {
    add("width", px(geo.width))
    add("max-width", "none")
    add("box-sizing", "border-box")
  }
  if (geo.height !== undefined) {
    add("height", px(geo.height))
    add("max-height", "none")
    add("box-sizing", "border-box")
  }
  return out
}

const rule = (id: string, declarations: string[]) => (declarations.length ? `[data-ve="${id}"]{${declarations.join(";")}}` : "")

export function buildCss(doc: PageDoc | null | undefined, site: CssRules): string {
  if (!doc) return ""
  const base: string[] = []
  const mobile: string[] = []
  const desktopGeometry: string[] = []
  for (const [id, element] of Object.entries(doc.elements)) {
    if (element.look?.desktop) base.push(rule(id, lookDeclarations(element.look.desktop, site)))
    if (element.look?.mobile) mobile.push(rule(id, lookDeclarations(element.look.mobile, site)))
    if (element.geo?.desktop) desktopGeometry.push(rule(id, geometryDeclarations(element.geo.desktop)))
    if (element.geo?.mobile) mobile.push(rule(id, geometryDeclarations(element.geo.mobile)))
  }
  const parts = [base.join("")]
  if (desktopGeometry.some(Boolean)) parts.push(`@media (min-width:${site.mobileMax + 1}px){${desktopGeometry.join("")}}`)
  if (mobile.some(Boolean)) parts.push(`@media (max-width:${site.mobileMax}px){${mobile.join("")}}`)
  return parts.filter(Boolean).join("\n")
}
