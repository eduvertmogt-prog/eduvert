import type { GlobalConfig } from 'payload'
import { authenticated } from '../access/published'
import { revalidateGlobal } from '../hooks/revalidate'
import { previewURL } from '../lib/sites'

// Study-abroad home "ReachBand" (components/reach-band.tsx in eduvert-studyabroad).
// The animation is built for exactly three stats in fixed slots (hero / courses / countries),
// each with its own CSS class and scroll timing, so the array is locked to three rows and the
// slot styling stays in code. The scribble is drawn under `titleMark`, so that text is kept short.

export const SaHomeReach: GlobalConfig = {
  slug: 'sa-home-reach',
  label: 'Study abroad · Home · Reach band',
  access: {
    // Globals cannot filter by status, so anonymous reads are allowed and drafts are
    // protected by `readVersions` (the version history needs a logged-in user or API key).
    read: () => true,
    readVersions: authenticated,
    update: authenticated,
  },
  admin: {
    preview: () => previewURL('sa', '/#reach'),
    livePreview: { url: () => previewURL('sa', '/') },
  },
  versions: { drafts: { autosave: false, validate: true }, max: 50 },
  hooks: { afterChange: [revalidateGlobal('sa', ['cms:global:sa-home-reach'])] },
  fields: [
    { name: 'kicker', type: 'text', required: true, maxLength: 32 },
    {
      type: 'row',
      fields: [
        { name: 'titleLine1', type: 'text', required: true, maxLength: 28, admin: { width: '34%', description: 'First line of the heading.' } },
        { name: 'titleLine2Lead', type: 'text', required: true, maxLength: 18, admin: { width: '33%', description: 'Second line, before the underlined words.' } },
        {
          name: 'titleMark',
          type: 'text',
          required: true,
          maxLength: 16,
          admin: { width: '33%', description: 'Underlined with the hand-drawn scribble. Keep it to two short words.' },
        },
      ],
    },
    { name: 'support', type: 'textarea', required: true, maxLength: 120 },
    {
      name: 'stats',
      type: 'array',
      minRows: 3,
      maxRows: 3,
      admin: {
        description: 'Exactly three, in this order: large photo, top-right photo, bottom-right photo. Each counts up as the visitor scrolls.',
        initCollapsed: false,
      },
      fields: [
        {
          type: 'row',
          fields: [
            { name: 'count', type: 'number', required: true, min: 1, max: 99999, admin: { width: '25%' } },
            {
              name: 'suffix',
              type: 'text',
              maxLength: 3,
              admin: { width: '25%', description: 'Shown after the number, e.g. +, L+, K+' },
            },
            {
              name: 'grouped',
              type: 'checkbox',
              defaultValue: false,
              admin: { width: '25%', description: 'Show thousands separators (1,500).' },
            },
            { name: 'label', type: 'text', required: true, maxLength: 16, admin: { width: '25%' } },
          ],
        },
        { name: 'image', type: 'upload', relationTo: 'media', required: true },
      ],
    },
    {
      name: 'trust',
      type: 'group',
      fields: [
        { name: 'heading', type: 'text', required: true, maxLength: 40 },
        { name: 'text', type: 'text', required: true, maxLength: 60 },
        { name: 'ctaLabel', type: 'text', required: true, maxLength: 24, admin: { description: 'Opens the counselling booking dialog.' } },
      ],
    },
  ],
}
