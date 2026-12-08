import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { postToDoc } from "../post.ts"
import { importPostsToDatabase } from "../post-import.ts"
import { can, ROLE_CAPS, type Capability, type Role } from "../roles.ts"
import { SITE_RULES } from "../../site.ts"

describe("editor roles", () => {
  const table: Record<Role, Record<Capability, boolean>> = {
    editor: { edit: true, publish: false, pages: false, staff: false },
    publisher: { edit: true, publish: true, pages: true, staff: false },
    admin: { edit: true, publish: true, pages: true, staff: true },
  }
  for (const [role, caps] of Object.entries(table) as [Role, Record<Capability, boolean>][]) {
    test(`${role}: ${Object.entries(caps).map(([c, ok]) => `${ok ? "" : "no "}${c}`).join(", ")}`, () => {
      for (const [cap, ok] of Object.entries(caps) as [Capability, boolean][]) assert.equal(can({ role }, cap), ok, `${role} ${cap}`)
    })
  }
  test("nobody signed in, or an unknown role, can do nothing", () => {
    for (const cap of ["edit", "publish", "pages", "staff"] as Capability[]) {
      assert.equal(can(null, cap), false)
      assert.equal(can(undefined, cap), false)
      assert.equal(can({ role: "owner" as Role }, cap), false)
    }
  })
  test("every role is listed", () => assert.deepEqual(Object.keys(ROLE_CAPS).sort(), ["admin", "editor", "publisher"]))
})

describe("importing posts into the editor database", () => {
  const ok = (slug: string, title = "A real article title") => ({ slug, title, doc: postToDoc({ title, summary: "A summary.", category: "Guides", date: "2026-12-08", image: null, blocks: [{ kind: "paragraph", text: "Body." }] }) })
  // A database address that can't be reached: every case below must be refused before any connection is tried.
  const run = (posts: ReturnType<typeof ok>[]) =>
    importPostsToDatabase({ url: "postgres://nobody:none@127.0.0.1:1/none", staffEmail: "editor@example.com", postPrefix: "/blog", posts, rules: SITE_RULES, write: true })

  test("an address the editor would refuse stops the whole run", async () => {
    await assert.rejects(run([ok("fine-post"), ok("Not_A_Valid_Address")]), /Not_A_Valid_Address: the address/)
  })
  test("a title the editor would refuse stops the whole run", async () => {
    await assert.rejects(run([ok("fine-post"), ok("short-title", "Hi")]), /short-title: the title/)
  })
  test("the same address twice stops the whole run", async () => {
    await assert.rejects(run([ok("same-post"), ok("same-post")]), /same-post: listed twice/)
  })
  test("a post that fails the post rules stops the whole run", async () => {
    const bad = ok("bad-post")
    ;(bad.doc.elements as Record<string, { text: string }>)["post.date"] = { text: "x".repeat(40) }
    await assert.rejects(run([ok("fine-post"), bad]), /bad-post:/)
  })
})
