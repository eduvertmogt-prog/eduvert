import { postgresAdapter } from '@payloadcms/db-postgres'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import path from 'path'
import { buildConfig } from 'payload'
import { fileURLToPath } from 'url'
import sharp from 'sharp'

import { Users } from './collections/Users'
import { Media } from './collections/Media'
import { Courses } from './collections/Courses'
import { Posts } from './collections/Posts'
import { SaHomeReach } from './globals/SaHomeReach'
import { siteURL } from './lib/sites'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

const databaseURL = process.env.DATABASE_URL || ''
// Guard: the PoC must only ever run against the local throwaway database.
if (process.env.POC_ALLOW_REMOTE_DB !== 'true' && !/@(127\.0\.0\.1|localhost):/.test(databaseURL)) {
  throw new Error('PoC refuses to start: DATABASE_URL is not a local database.')
}

export default buildConfig({
  serverURL: process.env.PAYLOAD_PUBLIC_SERVER_URL || 'http://127.0.0.1:3000',
  admin: {
    user: Users.slug,
    importMap: {
      baseDir: path.resolve(dirname),
    },
    livePreview: {
      collections: ['courses', 'posts'],
      globals: ['sa-home-reach'],
      breakpoints: [
        { label: 'Mobile', name: 'mobile', width: 390, height: 844 },
        { label: 'Tablet', name: 'tablet', width: 900, height: 1180 },
        { label: 'Desktop', name: 'desktop', width: 1440, height: 900 },
      ],
    },
  },
  collections: [Users, Media, Courses, Posts],
  globals: [SaHomeReach],
  // The sites' preview pages run on other origins and post back to the admin.
  cors: [siteURL.dm, siteURL.sa],
  csrf: [siteURL.dm, siteURL.sa],
  editor: lexicalEditor(),
  secret: process.env.PAYLOAD_SECRET || '',
  typescript: {
    outputFile: path.resolve(dirname, 'payload-types.ts'),
  },
  db: postgresAdapter({
    pool: {
      connectionString: databaseURL,
    },
  }),
  sharp,
  plugins: [],
})
