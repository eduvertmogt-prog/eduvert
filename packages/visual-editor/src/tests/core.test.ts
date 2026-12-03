import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { describe, test } from "node:test"
import { contrast, gradientColors, over, parseColor, requiredContrast, WHITE } from "../color.ts"
import { buildCss } from "../css.ts"
import { mergeDocs } from "../merge.ts"
import { addItem, addSection, diffDocs, duplicateItem, editedIds, geoOf, lookValue, moveItem, moveSection, removeItem, removeSection, resetElement, setContent, setGeo, setLook, setSeo } from "../editor/doc-ops.ts"
import { conformDoc, DocError, emptyDoc, patternMatches, ruleFor, validateDoc, type DocRules, type PageDoc, type SiteRules } from "../schema.ts"
import { wordingProblems } from "../editor/checker.ts"
import { annotate } from "../vite-plugin.ts"
import { autoAttrs } from "../runtime-attrs.ts"
import { CSS_RULES, SITE } from "../../site.ts"

/* Visual editor core (packages/visual-editor): rules, CSS, editing operations, contrast maths and the build plugin. */

const site: SiteRules = {
  fonts: SITE.fonts,
  sectionTypes: { faq: { lists: { items: { min: 1, max: 3, fields: { question: { max: 20, required: true } } } }, elements: { title: { text: { max: 30, required: true } } } } },
}
const rules: DocRules = {
  elements: { "hero.price": { lock: "content", why: "Fee from the fee table." }, "flight*": { lock: "all" }, "band.photo": { lock: "geometry" } },
  lists: { faqs: { min: 1, max: 3, fields: { question: { max: 10, required: true } }, why: "Three fit." }, "curriculum.*.topics": { min: 1, max: 2, fields: { text: { max: 5 } } } },
}
const problems = (input: unknown, r: DocRules | undefined = rules) => {
  try {
    validateDoc(input, site, r)
    return []
  } catch (error) {
    return (error as DocError).problems
  }
}

describe("document rules", () => {
  test("a normal edit passes, is cleaned, and version 1 is upgraded", () => {
    const doc = validateDoc({ v: 1, elements: { "hero.title": { text: "New\u0007 title", look: { desktop: { color: "#1769C2", fontSize: 44.04, fontWeight: 640 } } } } }, site, rules)
    assert.equal(doc.v, 2)
    assert.equal(doc.elements["hero.title"].text, "New title")
    assert.deepEqual(doc.elements["hero.title"].look?.desktop, { color: "#1769c2", fontSize: 44, fontWeight: 600 })
  })
  test("injection, unknown properties, bad ids and out-of-range values are refused", () => {
    assert.match(problems({ v: 2, elements: { a: { look: { desktop: { color: "red;}body{display:none" } } } } }).join(), /colour/)
    assert.match(problems({ v: 2, elements: { a: { look: { desktop: { position: "fixed" } } } } }).join(), /not an editable property/)
    assert.match(problems({ v: 2, elements: { 'x"]{}body{': { text: "x" } } }).join(), /not an element id/)
    assert.match(problems({ v: 2, elements: { a: { geo: { desktop: { x: 99999 } } } } }).join(), /between/)
    assert.match(problems({ v: 2, elements: { a: { src: "javascript:alert(1)" } } }).join(), /uploaded image/)
  })
  test("locks are enforced on the server: content, geometry and everything", () => {
    assert.match(problems({ v: 2, elements: { "hero.price": { text: "₹1" } } }).join(), /fee table/)
    assert.deepEqual(problems({ v: 2, elements: { "hero.price": { look: { desktop: { color: "#000000" } } } } }), [])
    assert.match(problems({ v: 2, elements: { "band.photo": { geo: { desktop: { x: 10 } } } } }).join(), /position and size are locked/)
    assert.match(problems({ v: 2, elements: { "flight.title": { look: { desktop: { color: "#000000" } } } } }).join(), /locked/)
  })
  test("lists: item counts, keys, and per-field text limits (also for nested lists by pattern)", () => {
    assert.deepEqual(problems({ v: 2, elements: {}, lists: { faqs: { items: [{ key: "o0" }, { key: "n1" }] } } }), [])
    assert.match(problems({ v: 2, elements: {}, lists: { faqs: { items: [{ key: "o0" }, { key: "o1" }, { key: "o2" }, { key: "n1" }] } } }).join(), /1 to 3 items\. Three fit\./)
    assert.match(problems({ v: 2, elements: {}, lists: { faqs: { items: [] } } }).join(), /1 to 3/)
    assert.match(problems({ v: 2, elements: {}, lists: { faqs: { items: [{ key: "o0" }, { key: "o0" }] } } }).join(), /repeated/)
    assert.match(problems({ v: 2, elements: {}, lists: { nope: { items: [{ key: "o0" }] } } }).join(), /not an editable list/)
    assert.match(problems({ v: 2, elements: { "faqs.n1.question": { text: "far too long here" } } }).join(), /at most 10/)
    assert.match(problems({ v: 2, elements: { "faqs.n1.question": { text: "  " } } }).join(), /can't be empty/)
    assert.match(problems({ v: 2, elements: { "curriculum.o3.topics.n1.text": { text: "toolong" } } }).join(), /at most 5/)
    assert.match(problems({ v: 2, elements: {}, lists: { "curriculum.o3.topics": { items: [{ key: "o0" }, { key: "o1" }, { key: "o2" }] } } }).join(), /1 to 2/)
  })
  test("sections: only library types allowed on the page, with their own rules", () => {
    const composed: DocRules = { sections: { allowed: ["faq"], max: 2 } }
    assert.deepEqual(problems({ v: 2, elements: { "s1.title": { text: "Hello" } }, sections: [{ id: "s1", type: "faq" }] }, composed), [])
    assert.match(problems({ v: 2, elements: {}, sections: [{ id: "s1", type: "unknown" }] }, composed).join(), /not a section/)
    assert.match(problems({ v: 2, elements: {}, sections: [{ id: "s1", type: "faq" }, { id: "s2", type: "faq" }, { id: "s3", type: "faq" }] }, composed).join(), /At most 2/)
    assert.match(problems({ v: 2, elements: { "s1.title": { text: "x".repeat(31) } }, sections: [{ id: "s1", type: "faq" }] }, composed).join(), /at most 30/)
    assert.match(problems({ v: 2, elements: {}, lists: { "s1.items": { items: [] } }, sections: [{ id: "s1", type: "faq" }] }, composed).join(), /1 to 3/)
    assert.match(problems({ v: 2, elements: {}, sections: [{ id: "s1", type: "faq" }] }, rules).join(), /not allowed|cannot have/)
  })
  test("SEO fields have length limits and need uploaded images", () => {
    assert.deepEqual(validateDoc({ v: 2, elements: {}, seo: { title: "T", noindex: true } }, site).seo, { title: "T", noindex: true })
    assert.match(problems({ v: 2, elements: {}, seo: { title: "x".repeat(71) } }).join(), /at most 70/)
    assert.match(problems({ v: 2, elements: {}, seo: { image: "https://evil.example/x.png" } }).join(), /uploaded image/)
  })
  test("rules tightened after saving: locked edits are dropped and listed, other problems reported, nothing breaks", () => {
    const stored = {
      v: 2,
      elements: { "band.photo": { geo: { desktop: { x: 30 } }, look: { desktop: { color: "#000000" } } }, "hero.price": { text: "₹1" }, "faqs.o0.question": { text: "much too long now" } },
    }
    const { doc, removed, problems } = conformDoc(stored, site, rules)
    assert.deepEqual(removed.sort(), ["band.photo: position and size", "hero.price: content"])
    assert.deepEqual(doc.elements["band.photo"], { look: { desktop: { color: "#000000" } } })
    assert.equal(doc.elements["hero.price"], undefined)
    assert.match(problems.join(), /at most 10/)
    assert.throws(() => conformDoc({ v: 2, elements: { a: { look: { desktop: { color: "red;}x{" } } } } }, site, rules), DocError, "safety checks still apply")
    const long = conformDoc({ v: 2, elements: { "post.body.n1.text": { text: "x".repeat(6000) } }, lists: { "post.body": { items: [{ key: "n1", variant: "paragraph" }] } } }, site, { lists: { "post.body": { min: 1, max: 10, variants: ["paragraph"], fields: { text: { max: 8000 } } } } })
    assert.equal(long.doc.elements["post.body.n1.text"].text?.length, 6000, "a long paragraph within the page's own limit survives")
    assert.deepEqual(long.problems, [])
  })
  test("patterns match one segment or a prefix", () => {
    assert.equal(patternMatches("a.*.b", "a.o1.b"), true)
    assert.equal(patternMatches("a.*.b", "a.o1.x.b"), false)
    assert.equal(patternMatches("flight*", "flight.title"), true)
    assert.equal(ruleFor({ "a*": 1, "a.b*": 2 }, "a.b.c"), 2)
  })
})

describe("CSS output", () => {
  test("look applies everywhere; geometry is per device; moves use translate, never transform", () => {
    const css = buildCss({ v: 2, elements: { t: { look: { desktop: { fontSize: 44, color: "#112233" }, mobile: { fontSize: 30 } }, geo: { desktop: { x: -40, y: 30 }, mobile: { hidden: true } } } } }, CSS_RULES)
    assert.match(css, /^\[data-ve="t"\]\{font-size:44px !important;color:#112233 !important/)
    assert.match(css, new RegExp(`@media \\(min-width:${SITE.mobileMax + 1}px\\)\\{\\[data-ve="t"\\]\\{translate:-40px 30px !important\\}\\}`))
    assert.doesNotMatch(css, /transform|opacity/)
    assert.equal(buildCss(null, CSS_RULES), "")
  })
  test("a template's shared design under a page's own edits: the page wins per property", () => {
    const merged = mergeDocs(
      { v: 2, elements: { h: { text: "Shared", look: { desktop: { color: "#111111", fontSize: 30 } } } } },
      { v: 2, elements: { h: { text: "Own", look: { desktop: { fontSize: 40 } } } } },
    )!
    assert.equal(merged.elements.h.text, "Own")
    assert.deepEqual(merged.elements.h.look?.desktop, { color: "#111111", fontSize: 40 })
  })
})

describe("editing operations", () => {
  test("setting, inheriting and clearing values; reset returns to the coded design and keeps lists", () => {
    let doc: PageDoc = { ...emptyDoc(), lists: { faqs: { items: [{ key: "o0" }] } } }
    doc = setLook(doc, "t", "desktop", { color: "#112233" })
    doc = setGeo(doc, "t", "mobile", { x: 5 })
    doc = setContent(doc, "t", { text: "Hi" })
    assert.deepEqual(lookValue(doc, "t", "mobile", "color"), { value: "#112233", inherited: true })
    assert.deepEqual(geoOf(doc, "t", "desktop"), {})
    assert.deepEqual(resetElement(doc, "t").lists, doc.lists, "resetting an element keeps the lists")
  })
  test("list items: add after, move, duplicate with their words, remove with their edits; keys are never reused", () => {
    const coded = [{ key: "o0" }, { key: "o1" }]
    let { doc, key } = addItem(emptyDoc(), "faqs", coded, "o0")
    assert.equal(key, "n1")
    assert.deepEqual(doc.lists?.faqs.items.map((i) => i.key), ["o0", "n1", "o1"])
    doc = setContent(doc, "faqs.n1.question", { text: "Q?" })
    doc = moveItem(doc, "faqs", doc.lists!.faqs.items, "n1", 1)
    assert.deepEqual(doc.lists?.faqs.items.map((i) => i.key), ["o0", "o1", "n1"])
    const dup = duplicateItem(doc, "faqs", doc.lists!.faqs.items, "o0", { question: "Coded question" })
    assert.equal(dup.key, "n2")
    assert.equal(dup.doc.elements["faqs.n2.question"].text, "Coded question")
    const removed = removeItem(dup.doc, "faqs", dup.doc.lists!.faqs.items, "n1")
    assert.equal(removed.elements["faqs.n1.question"], undefined, "a removed item's edits go too")
    assert.equal(addItem(setContent(removed, "faqs.n3.question", { text: "left over" }), "faqs", removed.lists!.faqs.items, null).key, "n4")
  })
  test("sections: add, move and remove (with everything inside)", () => {
    let { doc, id } = addSection(emptyDoc(), "hero", null)
    assert.equal(id, "s1")
    doc = addSection(doc, "faq", null).doc
    doc = setContent(doc, "s2.title", { text: "Q" })
    doc = moveSection(doc, "s2", -1)
    assert.deepEqual(doc.sections?.map((s) => s.id), ["s2", "s1"])
    doc = removeSection(doc, "s2")
    assert.deepEqual(doc.sections?.map((s) => s.id), ["s1"])
    assert.equal(doc.elements["s2.title"], undefined)
    assert.equal(addSection(doc, "faq", null).id, "s2", "ids of removed sections are reused only when nothing of them is left")
  })
  test("what changed between live and draft, in plain words", () => {
    const live: PageDoc = { v: 2, elements: { a: { text: "Old" } } }
    const draft: PageDoc = setSeo(setGeo(setContent(live, "a", { text: "New" }), "b", "mobile", { x: 4, hidden: true }), { title: "SEO" })
    const changes = diffDocs(live, draft, (id) => (id === "b" ? { text: "Coded" } : undefined))
    assert.deepEqual(changes.map((c) => `${c.area}:${c.device ?? ""}:${c.before}->${c.after}`), ["Text::Old->New", "Visibility:mobile:shown->hidden", "Position & size:mobile:as designed->x 4", "Search & sharing::as designed->title SEO"])
    assert.deepEqual([...editedIds(live, draft)].sort(), ["a", "b"])
    const listed = diffDocs(null, { v: 2, elements: {}, lists: { faqs: { items: [{ key: "o1" }, { key: "n1" }, { key: "o0" }, { key: "o3" }] } } }, () => undefined)
    assert.deepEqual(listed.map((c) => `${c.area}: ${c.before} → ${c.after}`), ["List: as designed → 4 items: 1 new, 1 removed, order changed"])
  })
})

describe("contrast maths (WCAG 2.2)", () => {
  test("ratios, thresholds and compositing", () => {
    assert.equal(Math.round(contrast(parseColor("#000000")!, WHITE) * 10) / 10, 21)
    assert.equal(Math.round(contrast(parseColor("rgb(118, 118, 118)")!, WHITE) * 100) / 100, 4.54)
    assert.equal(requiredContrast(16, 400), 4.5)
    assert.equal(requiredContrast(24, 400), 3)
    assert.equal(requiredContrast(19, 700), 3)
    assert.deepEqual(over(parseColor("rgba(0, 0, 0, 0.5)")!, WHITE), { r: 127.5, g: 127.5, b: 127.5, a: 1 })
    assert.equal(gradientColors("linear-gradient(rgb(1, 2, 3) 0%, rgba(4, 5, 6, 0.5) 100%)").length, 2)
    assert.deepEqual(parseColor("color(srgb 1 0 0 / 0.5)"), { r: 255, g: 0, b: 0, a: 0.5 }, "color-mix() results are measured too")
    assert.equal(parseColor("color(display-p3 1 0 0)"), null, "wide-gamut colours are reported as not measurable")
  })
})

describe("publishing check: wording of edited sentences", () => {
  test("the Study Abroad heading “A clearer a clear plan.” is flagged; normal sentences are not", () => {
    assert.deepEqual(wordingProblems("A clearer way forward."), [])
    assert.deepEqual(wordingProblems("A world of options. A clearer way forward."), [])
    const near = wordingProblems("A clearer a clear plan.")
    assert.equal(near.length, 1)
    assert.equal(near[0].severity, "warn")
    assert.match(near[0].message, /“clearer” and “clear”/)
  })
  test("the same word twice in a row blocks publishing (with a few natural exceptions)", () => {
    assert.equal(wordingProblems("Book a a counselling")[0]?.severity, undefined, "single letters are ignored")
    assert.equal(wordingProblems("Book the the counselling")[0].severity, "block")
    assert.deepEqual(wordingProblems("She had had enough"), [])
  })
})

describe("visitor pages carry editor markers only where an edit needs them", () => {
  test("in the editor and checks every prepared element is marked; visitors only see markers on edited elements", () => {
    const doc: PageDoc = { v: 2, elements: { "a.b.h21": { look: { desktop: { color: "#000000" } } } } }
    assert.deepEqual(autoAttrs({ doc: null, editing: true }, "a.b.p1", "lit"), { "data-ve": "a.b.p1", "data-ve-a": "", "data-ve-t": "lit" })
    assert.equal(autoAttrs({ doc, editing: false }, "a.b.p1", "lit"), undefined)
    assert.deepEqual(autoAttrs({ doc, editing: false }, "a.b.h21"), { "data-ve": "a.b.h21", "data-ve-a": "" })
  })
})

describe("build plugin: automatic element preparation", async () => {
  const require = createRequire(import.meta.url)
  const { parseAst } = (await import(require.resolve("rolldown/parseAst", { paths: [require.resolve("vite")] }))) as { parseAst: Parameters<typeof annotate>[2] }
  const run = (code: string) => annotate(code, "components/demo-card.tsx", parseAst)
  test("ids, text hooks, list indexes and image hooks", () => {
    const out = run(`export function Card({ items, src }) {\n  return <section className="x"><h2>Fixed title</h2><p>{items.length} things</p><ul>{items.map((item) => <li key={item}>{item}</li>)}</ul><img src={src} alt="A" /></section>\n}`)!
    assert.match(out, /^import \{ __veA, __veT, __veSrc, __veAlt, __veSet \} from "virtual:ve-runtime";/)
    assert.match(out, /<section \{\.\.\.__veA\("demo-card\.card\.section1"\)\}/)
    assert.match(out, /<h2 \{\.\.\.__veA\("demo-card\.card\.h21", "lit"\)\}>\{__veT\("demo-card\.card\.h21"\) \?\? <>Fixed title<\/>\}<\/h2>/)
    assert.match(out, /\{\.\.\.__veA\("demo-card\.card\.p1", "data"\)\}>\{__veT\("demo-card\.card\.p1"\) \?\? <>\{items\.length\} things<\/>\}/)
    assert.match(out, /items\.map\(\(item, __vei1\) => <li \{\.\.\.__veA\(`demo-card\.card\.li1\.\$\{__vei1\}`/)
    assert.match(out, /<img \{\.\.\.__veA\("demo-card\.card\.img1", "", "image"\)\} src=\{__veSrc\("demo-card\.card\.img1", src\)\} alt=\{__veAlt\("demo-card\.card\.img1", "A"\)\}/)
  })
  test("leaves hand-prepared elements, svg internals, form fields and mixed content alone; keeps 'use client' first", () => {
    const out = run(`"use client"\nexport const Box = () => <div {...ve("x", "box", "X")}><svg><path d="M0" /></svg><input name="n" /><p>Hi <b>there</b></p></div>`)!
    assert.match(out, /^"use client"\n/)
    assert.doesNotMatch(out, /<div \{\.\.\.__veA/)
    assert.doesNotMatch(out, /<path \{\.\.\.__veA|<input \{\.\.\.__veA/)
    assert.match(out, /<p \{\.\.\.__veA\("demo-card\.box\.p1"\)\}>Hi <b/)
  })
})

describe("blog posts: markup and import", async () => {
  const { parseInline, numberedStart, postFromDoc, postToDoc } = await import("../post.ts")
  const { htmlToBlocks } = await import("../post-import.ts")
  test("inline markup: bold, italic, links, bold links, line breaks; unsafe links lose their address", () => {
    assert.deepEqual(parseInline("A **b** *c* [d](/e) [**f**](https://x.test/g)\nh"), [
      { type: "text", text: "A " },
      { type: "strong", text: "b" },
      { type: "text", text: " " },
      { type: "em", text: "c" },
      { type: "text", text: " " },
      { type: "link", text: "d", href: "/e" },
      { type: "text", text: " " },
      { type: "link", text: "f", href: "https://x.test/g", strong: true },
      { type: "br", text: "" },
      { type: "text", text: "h" },
    ])
    assert.deepEqual(parseInline("[x](javascript:alert(1))"), [{ type: "text", text: "x" }, { type: "text", text: ")" }])
    assert.deepEqual(parseInline("**Talk to [our team](/contact) now**"), [
      { type: "strong", text: "Talk to " },
      { type: "link", text: "our team", href: "/contact", strong: true },
      { type: "strong", text: " now" },
    ], "links inside bold text keep working")
  })
  test("WordPress HTML becomes blocks without any HTML; numbering, bold links and line breaks survive", () => {
    const blocks = htmlToBlocks(`<div class="e-con"><h2 class="wp-block-heading"><strong>Why</strong></h2>
      <p class="wp-block-paragraph">See <a href="/study-abroad"><strong>our advisers</strong></a>,
      now.<br>Next line <script>alert(1)</script></p><ol start="7"><li>Seven</li><li>Eight</li></ol>
      <figure class="wp-block-table"><table><tr><td>A</td><td>B|C</td></tr></table></figure><h5>Tiny</h5><iframe src="x"></iframe></div>`)
    assert.deepEqual(blocks, [
      { kind: "heading", text: "Why" },
      { kind: "paragraph", text: "See [**our advisers**](/study-abroad), now.\nNext line" },
      { kind: "numbered", text: "7. Seven\nEight" },
      { kind: "table", text: "A | B/C" },
      { kind: "minorheading", text: "Tiny" },
    ])
    assert.deepEqual(numberedStart("7. Seven\nEight"), { start: 7, items: ["Seven", "Eight"] })
    assert.deepEqual(htmlToBlocks("<p>Kept&nbsp;together</p><p>&nbsp;</p>"), [{ kind: "paragraph", text: "Kept\u00a0together" }, { kind: "spacer", text: "" }], "non-breaking spaces and empty-line paragraphs survive")
  })
  test("a post document round-trips, and a new post starts with placeholder words", () => {
    const doc = postToDoc({ title: "T", summary: "S", category: "C", date: "2026-12-03", image: null, blocks: [{ kind: "paragraph", text: "P" }, { kind: "list", text: "a\nb" }] })
    const post = postFromDoc(doc)
    assert.equal(post.title, "T")
    assert.deepEqual(post.blocks.map((b) => [b.key, b.kind, b.text]), [["n1", "paragraph", "P"], ["n2", "list", "a\nb"]])
    assert.equal(postFromDoc(null).blocks.length, 1)
  })
})
