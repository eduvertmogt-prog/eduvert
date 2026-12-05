import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

/* The website's copy of the editor core must match the shared package it was copied from (see MANIFEST.json). */

const core = join(dirname(fileURLToPath(import.meta.url)), "..")
const manifestFile = join(core, "MANIFEST.json")

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    return statSync(full).isDirectory() ? files(full) : [full]
  })
}

test("ve/core has not been edited by hand since it was copied from packages/visual-editor", { skip: !existsSync(manifestFile) && "running inside the package itself" }, () => {
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as { files: Record<string, string> }
  const have = Object.fromEntries(
    files(core)
      .filter((f) => !f.endsWith("MANIFEST.json"))
      .map((f) => [relative(core, f).split("\\").join("/"), createHash("sha256").update(readFileSync(f)).digest("hex")]),
  )
  const changed = [...new Set([...Object.keys(manifest.files), ...Object.keys(have)])].filter((f) => manifest.files[f] !== have[f]).sort()
  assert.deepEqual(changed, [], "Change these in the eduvert repository's packages/visual-editor and run its sync script instead")
})
