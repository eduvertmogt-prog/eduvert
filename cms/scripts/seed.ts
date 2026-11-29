// Seeds the PoC database with exactly what the two sites render today.
//   pnpm payload run scripts/seed.ts
// Writes login details to ./.poc-credentials (gitignored).
import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getPayload } from 'payload'
import config from '../src/payload.config'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const saPublic = path.resolve(root, '../eduvert-studyabroad/public')

const payload = await getPayload({ config })

async function ensureUser(email: string, data: Record<string, unknown>) {
  const found = await payload.find({ collection: 'users', where: { email: { equals: email } }, limit: 1 })
  if (found.docs[0]) return payload.update({ collection: 'users', id: found.docs[0].id, data })
  return payload.create({ collection: 'users', data: { email, ...data } as never })
}

const adminPassword = randomBytes(12).toString('base64url')
const previewKey = randomBytes(24).toString('hex')
await ensureUser('admin@poc.local', { password: adminPassword })
await ensureUser('preview-bot@poc.local', { password: randomBytes(24).toString('hex'), enableAPIKey: true, apiKey: previewKey })
writeFileSync(
  path.resolve(root, '.poc-credentials'),
  `CMS admin: http://127.0.0.1:3000/admin (not localhost: see ../dev.sh)\nemail: admin@poc.local\npassword: ${adminPassword}\n\n# Put this in both sites' .dev.vars as CMS_PREVIEW_API_KEY\nCMS_PREVIEW_API_KEY=${previewKey}\n`,
)

// --- DM: SEO course page ---------------------------------------------------
const course = JSON.parse(readFileSync(path.resolve(root, 'seed/seo-course.json'), 'utf8'))
const existingCourse = await payload.find({ collection: 'courses', where: { slug: { equals: course.slug } }, limit: 1, draft: true })
if (existingCourse.docs[0]) {
  await payload.update({ collection: 'courses', id: existingCourse.docs[0].id, data: { ...course, _status: 'published' } })
} else {
  await payload.create({ collection: 'courses', data: { ...course, _status: 'published' } })
}

// --- SA: home ReachBand ------------------------------------------------------
// Values copied from eduvert-studyabroad/components/reach-band.tsx at bb95bfd.
const reachImages = [
  { file: 'reach/universities.jpg', alt: 'Stone university courtyard with arched walkways and a central path' },
  { file: 'reach/courses.jpg', alt: 'Study desk with an open textbook, laptop, notebooks, and a reading lamp' },
  { file: 'reach/countries.jpg', alt: 'Travel map with a passport, a camera, and a model plane' },
]
const mediaIds: (number | string)[] = []
for (const image of reachImages) {
  const filename = path.basename(image.file)
  const found = await payload.find({ collection: 'media', where: { filename: { equals: filename } }, limit: 1 })
  const doc = found.docs[0] ?? (await payload.create({ collection: 'media', data: { alt: image.alt }, filePath: path.join(saPublic, image.file) }))
  mediaIds.push(doc.id)
}

await payload.updateGlobal({
  slug: 'sa-home-reach',
  data: {
    _status: 'published',
    kicker: 'The possibilities',
    titleLine1: 'A world of options.',
    titleLine2Lead: 'A clearer',
    titleMark: 'way forward.',
    support: 'Explore courses, countries, and universities with guidance built around your ambitions.',
    stats: [
      { count: 1500, suffix: '+', grouped: true, label: 'Universities', image: mediaIds[0] },
      { count: 3, suffix: 'L+', grouped: false, label: 'Courses', image: mediaIds[1] },
      { count: 22, suffix: '+', grouped: false, label: 'Countries', image: mediaIds[2] },
    ],
    trust: { heading: 'Guidance backed by credentials.', text: 'CCA Certified Career Analyst.', ctaLabel: 'Book a counselling' },
  } as never,
})

payload.logger.info('Seed complete. Credentials in .poc-credentials')
process.exit(0)
