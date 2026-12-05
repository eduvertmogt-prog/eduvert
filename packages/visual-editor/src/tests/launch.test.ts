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

describe("CRM deactivation ends editor access (no second step)", async () => {
  const { crmCheckOutcome, crmSessionStep, CRM_RECHECK_SECONDS, CRM_GRACE_MINUTES } = await import("../crm-link.ts")
  test("a CRM session is re-checked once a minute", () => {
    assert.equal(crmSessionStep(5), "ok")
    assert.equal(crmSessionStep(CRM_RECHECK_SECONDS), "check")
  })
  test("deactivated in the CRM: the session ends at the next check", () => {
    assert.equal(crmCheckOutcome(false, 61), "end")
  })
  test("still active: it carries on", () => {
    assert.equal(crmCheckOutcome(true, 61), "keep")
  })
  test("CRM unreachable: a recently checked session carries on, then stops", () => {
    assert.equal(crmCheckOutcome(null, 5 * 60), "keep")
    assert.equal(crmCheckOutcome(null, CRM_GRACE_MINUTES * 60 + 1), "end")
  })
})

describe("visitor page cache: what may be served from cache", async () => {
  const { pageCacheKey } = await import("../page-cache.ts")
  const req = (url: string, headers: Record<string, string> = {}, method = "GET") => new Request(url, { method, headers })
  test("a plain visitor page load is cached by address (ad-tracking parameters ignored)", () => {
    assert.equal(pageCacheKey(req("https://site.example/about")), "https://site.example/about")
    assert.equal(pageCacheKey(req("https://site.example/studyabroad?utm_source=google&gclid=x")), "https://site.example/studyabroad")
  })
  test("staff, previews, checks, editor and APIs always render", () => {
    assert.equal(pageCacheKey(req("https://site.example/about", { cookie: "a=1; ve_session=abcdefghijklmnopqrstuvwxyz" })), null)
    assert.equal(pageCacheKey(req("https://site.example/about?ve=edit")), null)
    for (const p of ["/edit", "/edit/api/docs", "/api/enquiries", "/media/dm/x.png", "/_next/image"]) assert.equal(pageCacheKey(req(`https://site.example${p}`)), null, p)
    assert.equal(pageCacheKey(req("https://site.example/about", {}, "POST")), null)
  })
  test("client-side navigations (RSC requests) always render", () => {
    assert.equal(pageCacheKey(req("https://site.example/about", { rsc: "1" })), null)
    assert.equal(pageCacheKey(req("https://site.example/about", { "x-vinext-rsc-render-mode": "x" })), null)
  })
})

describe("visitor page cache: never keeps a page rendered while KV is catching up", async () => {
  const { versionSettled, SETTLE_MS } = await import("../page-cache.ts")
  test("within the settling time after a publish, pages are not stored", () => {
    const publishedAt = 1_765_000_000_000
    assert.equal(versionSettled(String(publishedAt), publishedAt + 10_000), false)
    assert.equal(versionSettled(String(publishedAt), publishedAt + SETTLE_MS + 1), true)
  })
  test("a site that never published anything caches straight away", () => {
    assert.equal(versionSettled("0", Date.now()), true)
  })
})
