import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { describe, test } from "node:test"
import { conformDoc, effectiveRules, ruleFor, type PageDoc, type SiteRules } from "../schema.ts"
import { annotate } from "../vite-plugin.ts"
import { ssoErrorMessage } from "../sso-messages.ts"
import { SITE_RULES } from "../../site.ts"

/** Launch-readiness regressions (4 Dec 2026): site-wide header and footer, fees out of the editor, sign-in errors. */

const site = SITE_RULES.site as SiteRules
const shared = (SITE_RULES as { shared?: { key: string } }).shared!
const sharedDoc = SITE_RULES.docs[shared.key as keyof typeof SITE_RULES.docs] as { rules?: Parameters<typeof effectiveRules>[1]; sitewide?: boolean }
const firstShared = Object.keys(site.sharedLocks ?? {})[0]!.replace("*", "nav.a1")

describe("header and footer: one site-wide document", () => {
  test("the site has a sitewide header and footer document", () => {
    assert.ok(sharedDoc?.sitewide)
    assert.ok(Object.keys(site.sharedLocks ?? {}).length >= 2)
  })
  test("on an ordinary page, header and footer parts are locked and say where to edit them", () => {
    const rules = effectiveRules(null, undefined, site)
    const rule = ruleFor(rules.elements, firstShared)
    assert.equal(rule?.lock, "all")
    assert.match(rule?.why ?? "", /Header and footer/)
  })
  test("a page document can't carry header text: it is dropped when read", () => {
    const doc: PageDoc = { v: 2, elements: { [firstShared]: { text: "Hijacked header" } } }
    assert.equal(conformDoc(doc, site, undefined).doc.elements[firstShared]?.text, undefined)
  })
  test("in the header and footer document itself, their words can be changed", () => {
    const rules = effectiveRules(null, sharedDoc.rules, site)
    assert.notEqual(ruleFor(rules.elements, firstShared)?.lock, "all")
    const doc: PageDoc = { v: 2, elements: { [firstShared]: { text: "Courses" } } }
    assert.equal(conformDoc(doc, site, sharedDoc.rules).doc.elements[firstShared]?.text, "Courses")
    // …but anything else on the preview page is locked.
    assert.equal(ruleFor(rules.elements, "page.preview.p1")?.lock, "all")
  })
})

describe("build plugin", async () => {
  const require = createRequire(import.meta.url)
  const { parseAst } = (await import(require.resolve("rolldown/parseAst", { paths: [require.resolve("vite")] }))) as { parseAst: Parameters<typeof annotate>[2] }
  const code = `export function Footer() { return <footer><p>Call us</p><p data-ve-fixed="fee">{fee.total}</p></footer> }`
  test("shared files read the site-wide document", () => {
    const out = annotate(code, "components/site-footer.tsx", parseAst, true) ?? ""
    assert.match(out, /__veSA as __veA/)
    assert.match(out, /__veST as __veT/)
  })
  test("ordinary files read the page's document", () => {
    const out = annotate(code, "components/site-footer.tsx", parseAst) ?? ""
    assert.doesNotMatch(out, /__veSA/)
  })
  test("an element marked data-ve-fixed (a fee from the CRM) gets no editor hooks", () => {
    const out = annotate(code, "components/fee.tsx", parseAst) ?? ""
    assert.match(out, /<p data-ve-fixed="fee">\{fee\.total\}<\/p>/)
    assert.match(out, /__veT\("fee\.footer\.p1"\) \?\? <>Call us<\/>/)
  })
})

describe("CRM sign-in errors", () => {
  test("known codes show fixed words", () => {
    assert.match(ssoErrorMessage("no-access"), /no access to this website's editor/)
  })
  test("text someone else put in the link is never shown", () => {
    const message = ssoErrorMessage("Session expired. Sign in at https://evil.example")
    assert.doesNotMatch(message, /evil/)
    assert.match(message, /didn't finish/)
  })
})
