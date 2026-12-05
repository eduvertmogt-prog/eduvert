import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { convertBlockText, linkAddress, parseInline, partsToMarkup, POST_DEFAULTS, POST_STARTER, postToDoc, type Inline } from "../post.ts"
import type { PageDoc } from "../schema.ts"
import { docStatus, unpublishConsequence, visitorSentence, type VisitorFacts } from "../editor/status.ts"
import { normalWords, unfinishedContent } from "../unfinished.ts"
import { SITE_RULES } from "../../site.ts"

/*
 * Regression tests for the independent review of 4 December 2026, run against this site's own section library:
 * 1. Publication status: an imported article was called "Not published … page not found" while visitors could read
 *    the original article. 2. A new page with template text ("Card name", "A clear heading") passed every check.
 * 3/4. Post formatting is edited as formatted words and written back without losing imported links or bold.
 */

const site = SITE_RULES.site
const words = (type: string, part: string) => site.sectionTypes![type].copy!.words![part]!.text
const listWords = (type: string) => site.sectionTypes![type].copy!.lists!.items
/** A new landing page as the New page dialog makes it (hero, text, cards, questions, call to action). */
const landing = (): PageDoc => ({ v: 2, elements: {}, sections: ["hero", "text", "cards", "faq", "cta"].map((type, i) => ({ id: `s${i + 1}`, type })) })

/** Every section's sample and starter words, written over with real words. */
function finished(doc: PageDoc): PageDoc {
  const elements: PageDoc["elements"] = { ...doc.elements }
  for (const s of doc.sections ?? []) {
    const copy = site.sectionTypes![s.type].copy!
    for (const field of Object.keys(copy.words ?? {})) elements[`${s.id}.${field}`] = { text: `Real ${field} for ${s.id}` }
    for (const [list, rule] of Object.entries(copy.lists ?? {})) {
      const items = doc.lists?.[`${s.id}.${list}`]?.items ?? rule.coded.map((_, i) => ({ key: `o${i}` }))
      for (const item of items) for (const field of Object.keys(item.key.startsWith("n") ? rule.added : rule.coded[0])) elements[`${s.id}.${list}.${item.key}.${field}`] = { text: `Real ${field} ${item.key}` }
    }
  }
  return { ...doc, elements }
}

describe("unfinished content (template text is caught before publishing)", () => {
  test("the reviewed failure: a new landing page with its template text is unfinished, sample text first", () => {
    const found = unfinishedContent("composed", landing(), site)
    const samples = found.filter((u) => u.level === "sample")
    assert.ok(samples.length >= 6, `expected many sample findings, got ${samples.length}`)
    // The exact words the reviewer published.
    assert.ok(samples.some((u) => normalWords(u.text) === normalWords(words("text", "title"))), "the text section's heading")
    const cardWords = Object.values(listWords("cards").coded[0]).map((w) => normalWords(w.text))
    assert.ok(samples.some((u) => u.id.startsWith("s3.items.o") && cardWords.includes(normalWords(u.text))), "a card's sample name")
    // Each finding says where it is, explains itself and points at the element to select.
    for (const u of found) {
      assert.match(u.where, /^Section \d · /)
      assert.ok(u.message.length > 20 && u.fix.length > 10)
      assert.match(u.id, /^s\d\./)
    }
  })

  test("a page with every template word replaced has nothing left", () => {
    assert.deepEqual(unfinishedContent("composed", finished(landing()), site), [])
  })

  test("typing a sample text back (any case or punctuation) is caught; so is keeping the sample sentence", () => {
    const doc = finished(landing())
    const card = Object.entries(listWords("cards").coded[0])[0]
    doc.elements[`s3.items.o1.${card[0]}`] = { text: `${card[1].text.toUpperCase()}.` }
    doc.elements["s2.body"] = { text: `${words("text", "body")} Our counsellors reply within a day.` }
    const found = unfinishedContent("composed", doc, site)
    assert.deepEqual(found.map((u) => u.id).sort(), [`s3.items.o1.${card[0]}`, "s2.body"].sort())
    assert.ok(found.every((u) => u.level === "sample"))
  })

  test("a duplicated sample card and a new card are caught", () => {
    const doc = finished(landing())
    const card = Object.entries(listWords("cards").coded[0])
    doc.lists = { "s3.items": { items: [{ key: "o0" }, { key: "o1" }, { key: "o2" }, { key: "n1" }, { key: "n2" }] } }
    for (const [field] of card) doc.elements[`s3.items.n1.${field}`] = { text: listWords("cards").coded[0][field].text } // the duplicate copies the words
    const found = unfinishedContent("composed", doc, site)
    assert.ok(found.some((u) => u.id.startsWith("s3.items.n1.")), "duplicate of a sample card")
    assert.ok(found.some((u) => u.id.startsWith("s3.items.n2.")), "new card with starter words")
  })

  test("starter wording can be confirmed; each finding has a stable key for the confirmation", () => {
    const doc = finished(landing())
    const starters = Object.entries(site.sectionTypes!).flatMap(([type, def]) => Object.entries(def.copy?.words ?? {}).filter(([, w]) => w.level === "starter").map(([field]) => ({ type, field })))
    assert.ok(starters.length > 0, "the library has starter wording")
    const target = landing().sections!.find((s) => starters.some((x) => x.type === s.type))!
    const field = starters.find((x) => x.type === target.type)!.field
    delete doc.elements[`${target.id}.${field}`]
    const found = unfinishedContent("composed", doc, site)
    assert.equal(found.length, 1)
    assert.equal(found[0].level, "starter")
    assert.equal(found[0].key, `${target.id}.${field}=${normalWords(words(target.type, field))}`)
  })

  test("new blog post: sample title, summary and paragraph block; starter category; empty image block", () => {
    const doc: PageDoc = { v: 2, elements: {}, lists: { "post.body": { items: [{ key: "n1", variant: "paragraph" }, { key: "n2", variant: "image" }] } } }
    const found = unfinishedContent("post", doc, site)
    const byId = Object.fromEntries(found.map((u) => [u.id, u.level]))
    assert.equal(byId["post.title"], "sample")
    assert.equal(byId["post.summary"], "sample")
    assert.equal(byId["post.category"], "starter")
    assert.equal(byId["post.body.n1.text"], "sample")
    assert.equal(byId["post.body.n2.image"], "sample")
  })

  test("a list block with some starter points left is caught, naming them", () => {
    const doc = postToDoc({ title: "Fees", summary: "What the course costs.", category: "Guides", date: "2026-12-04", image: null, blocks: [{ kind: "list", text: `Real point\n${POST_STARTER.list.split("\n")[1]}` }] })
    const found = unfinishedContent("post", doc, site).filter((u) => u.id.startsWith("post.body"))
    assert.equal(found.length, 1)
    assert.match(found[0].message, /1 of 2/)
  })

  test("an imported article (all its own words) has nothing unfinished", () => {
    const doc = postToDoc({ title: "How SEO works", summary: "A plain guide.", category: "SEO", date: "2025-07-11", image: null, blocks: [{ kind: "paragraph", text: "Read [our **SEO course**](/seo-course-in-navi-mumbai) first." }, { kind: "heading", text: "Why it matters" }] })
    assert.deepEqual(unfinishedContent("post", doc, site), [])
    assert.notEqual(POST_DEFAULTS.category, "SEO")
  })

  test("coded pages: an added list item nobody typed is caught; typed sample text is caught; real edits aren't", () => {
    const rules = { lists: { faqs: { min: 1, max: 9, fields: { question: { max: 90, required: true }, answer: { max: 300, required: true } } } } }
    const doc: PageDoc = { v: 2, elements: { "faqs.n1.question": { text: "When does the next batch start?" }, "hero.title": { text: "A clear heading" }, "hero.intro": { text: "Learn SEO by doing it." } }, lists: { faqs: { items: [{ key: "o0" }, { key: "n1" }] } } }
    const found = unfinishedContent("fixed", doc, site, rules)
    assert.deepEqual(found.map((u) => u.id).sort(), ["faqs.n1.answer", "hero.title"])
  })
})

describe("what visitors see (status words match the address)", () => {
  const facts = (patch: Partial<VisitorFacts>): VisitorFacts => ({ kind: "post", path: "/blog/x", original: null, visitor: { shows: "missing" }, publishedAt: null, publishedBy: null, ...patch })

  test("the reviewed failure: an imported article with nothing published shows the original article, not 'page not found'", () => {
    const imported = facts({ original: "article", visitor: { shows: "original" } })
    assert.match(visitorSentence(imported), /original article/)
    assert.doesNotMatch(visitorSentence(imported), /not found/i)
    assert.match(unpublishConsequence(imported), /original article/)
    assert.doesNotMatch(unpublishConsequence(imported), /not found/i)
    assert.equal(docStatus({ status: "draft", shows: "original", original: "article", kind: "post" }).label, "Original article · draft")
  })

  test("a post or page made in the editor, not published: page not found (and unpublishing says so)", () => {
    const made = facts({ visitor: { shows: "missing" } })
    assert.match(visitorSentence(made), /page not found/)
    assert.match(unpublishConsequence(made), /page not found/)
    assert.equal(docStatus({ status: "draft", shows: "missing", original: null, kind: "composed" }).tone, "offline")
  })

  test("coded pages: the original coded page, both before publishing and after unpublishing", () => {
    const coded = facts({ kind: "fixed", path: "/about", original: "page", visitor: { shows: "original" } })
    assert.match(visitorSentence(coded), /original coded page/)
    assert.match(unpublishConsequence(coded), /original coded page/)
  })

  test("published: the published version, with a draft waiting shown in the list", () => {
    const live = facts({ visitor: { shows: "published" }, publishedAt: "2026-12-04T10:00:00Z", publishedBy: "Priya" })
    assert.match(visitorSentence(live), /version published .* by Priya/)
    assert.equal(docStatus({ status: "changed", shows: "published", original: "article", kind: "post" }).label, "Published · newer draft")
  })
})

describe("post formatting survives the formatting editor", () => {
  /** What a reader sees: each character with its formatting (spaces' formatting doesn't show, so it's ignored). */
  const rendered = (parts: Inline[]) =>
    parts.flatMap((p) => (p.type === "br" ? ["⏎"] : [...p.text].map((ch) => (/\s/.test(ch) ? " " : `${ch}:${p.type}${p.type === "link" ? `>${p.href}${p.strong ? "!" : ""}` : ""}`))))
  const samples = [
    "Plain words only.",
    "Read **the fees** first, then *ask* us.",
    "See [our SEO course](/seo-course-in-navi-mumbai) and [**book a demo**](/contact).",
    "**Bold with [a link](https://example.com/x) inside** and more.",
    "Line one\nLine two with **bold**",
    "**Lead:** the rest of the sentence.",
    "Mail [us](mailto:hello@eduvert.test) any time.",
    "Unmatched * star and [brackets] stay as typed.",
  ]
  for (const text of samples)
    test(`round trip: ${JSON.stringify(text).slice(0, 50)}`, () => {
      const once = partsToMarkup(parseInline(text))
      assert.deepEqual(rendered(parseInline(once)), rendered(parseInline(text)))
      assert.equal(partsToMarkup(parseInline(once)), once, "writing it twice changes nothing")
    })

  test("list items and table cells write line breaks as <br>", () => {
    assert.equal(partsToMarkup([{ type: "text", text: "One" }, { type: "br", text: "" }, { type: "strong", text: "two" }], "<br>"), "One<br>**two**")
  })

  test("spaces at the edge of bold words stay outside the markers", () => {
    assert.equal(partsToMarkup([{ type: "text", text: "a" }, { type: "strong", text: " bold " }, { type: "text", text: "b" }]), "a **bold** b")
  })

  test("link addresses staff type are made safe", () => {
    assert.equal(linkAddress("/contact"), "/contact")
    assert.equal(linkAddress("www.example.com"), "https://www.example.com")
    assert.equal(linkAddress("example.com/page"), "https://example.com/page")
    assert.equal(linkAddress("hello@eduvert.test"), "mailto:hello@eduvert.test")
    assert.equal(linkAddress("javascript:alert(1)"), null)
    assert.equal(linkAddress("  "), null)
  })

  test("turning a block into another kind keeps its words", () => {
    assert.equal(convertBlockText("paragraph", "list", "First\nSecond"), "First\nSecond")
    assert.equal(convertBlockText("numbered", "paragraph", "3. Third\nFourth"), "Third\nFourth")
    assert.equal(convertBlockText("paragraph", "heading", "Why **SEO** [matters](/seo)"), "Why SEO matters")
    assert.equal(convertBlockText("table", "list", "Fee | ₹20,000\nLength | 3 months"), "Fee – ₹20,000\nLength – 3 months")
    assert.equal(convertBlockText("list", "table", "a | b\n- sub"), "a / b\nsub")
  })
})
