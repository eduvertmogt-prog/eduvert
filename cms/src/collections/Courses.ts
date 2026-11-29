import type { CollectionConfig, Field } from 'payload'
import { authenticated, publishedOrAuthenticated } from '../access/published'
import { revalidateCollection, revalidateCollectionDelete } from '../hooks/revalidate'
import { previewURL } from '../lib/sites'

// Mirrors the `Course` type in eduvert-digital-marketing-course/components/courses/course-data.ts
// plus the per-course `focusedCourseContent` entry. Only fields the page actually renders are
// modelled; fees stay in code (program-fees.ts) because the CRM reads them too.

const textList = (name: string, label: string, maxLength: number, extra: Partial<Field> = {}): Field =>
  ({
    name,
    label,
    type: 'array',
    fields: [{ name: 'text', type: 'text', required: true, maxLength }],
    ...extra,
  }) as Field

const courseTags = (doc: Record<string, unknown>) => ['cms:courses', `cms:courses:${doc.slug}`]

export const Courses: CollectionConfig = {
  slug: 'courses',
  admin: {
    useAsTitle: 'title',
    defaultColumns: ['title', 'slug', '_status', 'updatedAt'],
    preview: (doc) => previewURL('dm', `/${doc.slug}`),
    livePreview: { url: ({ data }) => previewURL('dm', `/${data.slug}`) },
  },
  access: {
    read: publishedOrAuthenticated,
    create: authenticated,
    update: authenticated,
    delete: authenticated,
  },
  versions: { drafts: { autosave: false, validate: true }, maxPerDoc: 50 },
  hooks: {
    afterChange: [revalidateCollection('dm', courseTags)],
    afterDelete: [revalidateCollectionDelete('dm', courseTags)],
  },
  fields: [
    {
      name: 'slug',
      type: 'text',
      required: true,
      unique: true,
      index: true,
      // The CRM stores this slug on enquiries, fees and batches, so it can never change once created.
      // Enforced with a hook rather than `access.update: false`: field access strips the value from
      // updates, which made "Restore this version" fail required-field validation.
      hooks: { beforeChange: [({ value, originalDoc }) => originalDoc?.slug ?? value] },
      admin: { description: 'URL path and CRM key. Changes are ignored after the course is created.' },
    },
    {
      name: 'title',
      type: 'text',
      required: true,
      maxLength: 70,
      admin: { description: 'Page h1 and the course name sent with enquiries.' },
    },
    {
      name: 'description',
      type: 'textarea',
      required: true,
      maxLength: 200,
      admin: { description: 'Search result description (meta description).' },
    },
    {
      type: 'row',
      fields: [
        { name: 'duration', type: 'text', maxLength: 24, admin: { width: '50%' } },
        { name: 'learningMode', type: 'text', maxLength: 40, admin: { width: '50%' } },
      ],
    },
    {
      type: 'tabs',
      tabs: [
        {
          label: 'Hero & practice',
          fields: [
            {
              name: 'focused',
              type: 'group',
              label: false,
              fields: [
                { name: 'outcome', type: 'textarea', required: true, maxLength: 140, admin: { description: 'Hero line under the title.' } },
                { name: 'demoLabel', type: 'text', maxLength: 30, admin: { description: 'Hero demo button label.' } },
                { name: 'example', type: 'text', required: true, maxLength: 60, admin: { description: 'Illustrative practice example title.' } },
                textList('tasks', 'Practice example steps', 160, { minRows: 1, maxRows: 4 }),
                {
                  name: 'comparison',
                  type: 'array',
                  admin: { description: 'Rows of “What to check before you enrol”. Duration and total fee rows are added automatically.' },
                  maxRows: 6,
                  fields: [
                    { name: 'question', type: 'text', required: true, maxLength: 80 },
                    { name: 'answer', type: 'textarea', required: true, maxLength: 220 },
                  ],
                },
              ],
            },
            textList('practicalWork', 'Practical work', 120, { minRows: 1, maxRows: 6 }),
          ],
        },
        {
          label: 'Curriculum',
          fields: [
            {
              name: 'curriculum',
              type: 'array',
              minRows: 1,
              maxRows: 10,
              fields: [
                { name: 'title', type: 'text', required: true, maxLength: 60 },
                textList('topics', 'Topics', 60, { minRows: 1 }),
              ],
            },
          ],
        },
        {
          label: 'Tools & audience',
          fields: [
            {
              name: 'tools',
              type: 'array',
              maxRows: 8,
              fields: [
                { name: 'name', type: 'text', required: true, maxLength: 40 },
                { name: 'detail', type: 'text', required: true, maxLength: 40 },
              ],
            },
            textList('audience', 'Who it is for', 90, { minRows: 1, maxRows: 6 }),
            textList('enquiryPoints', 'Enquiry box points', 90, { maxRows: 5 }),
          ],
        },
        {
          label: 'FAQs & CTA',
          fields: [
            {
              name: 'faqs',
              type: 'array',
              fields: [
                { name: 'question', type: 'text', required: true, maxLength: 120 },
                {
                  name: 'answerSource',
                  type: 'select',
                  defaultValue: 'text',
                  required: true,
                  options: [
                    { label: 'Written answer', value: 'text' },
                    { label: 'Current fee (from the fee table in code)', value: 'fee' },
                  ],
                },
                {
                  name: 'answer',
                  type: 'textarea',
                  maxLength: 600,
                  admin: { condition: (_, sibling) => sibling?.answerSource !== 'fee' },
                },
              ],
            },
            {
              name: 'ctaLabel',
              type: 'text',
              required: true,
              maxLength: 28,
              admin: { description: 'Enquiry button. The button does not wrap, so keep it to 28 characters.' },
            },
          ],
        },
      ],
    },
  ],
}
