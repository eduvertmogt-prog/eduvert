import {
  BoldFeature,
  FixedToolbarFeature,
  HeadingFeature,
  InlineToolbarFeature,
  ItalicFeature,
  LinkFeature,
  OrderedListFeature,
  ParagraphFeature,
  UnorderedListFeature,
  lexicalEditor,
} from '@payloadcms/richtext-lexical'
import type { CollectionConfig } from 'payload'
import { authenticated, publishedOrAuthenticated } from '../access/published'
import { revalidateCollection, revalidateCollectionDelete } from '../hooks/revalidate'
import { previewURL } from '../lib/sites'

// DM blog post. The rich-text features are limited to what the site's ArticleBlock renderer
// supports (paragraph, h2/h3, lists, bold, italic, links) so editors cannot add markup
// the design cannot show.

const postTags = (doc: Record<string, unknown>) => ['cms:posts', `cms:posts:${doc.slug}`]

export const Posts: CollectionConfig = {
  slug: 'posts',
  admin: {
    useAsTitle: 'title',
    defaultColumns: ['title', 'slug', 'category', '_status', 'publishedOn'],
    preview: (doc) => previewURL('dm', `/blog/${doc.slug}`),
    livePreview: { url: ({ data }) => previewURL('dm', `/blog/${data.slug}`) },
  },
  access: {
    read: publishedOrAuthenticated,
    create: authenticated,
    update: authenticated,
    delete: authenticated,
  },
  versions: { drafts: { autosave: false, validate: true }, maxPerDoc: 50 },
  hooks: {
    afterChange: [revalidateCollection('dm', postTags)],
    afterDelete: [revalidateCollectionDelete('dm', postTags)],
  },
  fields: [
    { name: 'title', type: 'text', required: true, maxLength: 140 },
    {
      name: 'slug',
      type: 'text',
      required: true,
      unique: true,
      index: true,
      validate: (value: unknown) =>
        typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) ? true : 'Use lowercase letters, numbers and hyphens only.',
      admin: { description: 'Served at /blog/<slug>. Changing it after publishing breaks existing links.' },
    },
    {
      type: 'row',
      fields: [
        {
          name: 'category',
          type: 'select',
          required: true,
          admin: { width: '50%' },
          options: ['Digital Marketing', 'SEO & Search', 'Social Media Marketing', 'Career & Skills', 'AI & Marketing', 'Paid Advertising', 'Analytics'],
        },
        { name: 'publishedOn', type: 'date', required: true, admin: { width: '50%', date: { pickerAppearance: 'dayOnly' } } },
      ],
    },
    { name: 'summary', type: 'textarea', required: true, maxLength: 220, admin: { description: 'Listing card text and search description.' } },
    {
      name: 'mark',
      type: 'select',
      defaultValue: 'letters',
      required: true,
      admin: { description: 'Illustration on the listing card when there is no featured image.' },
      options: ['letters', 'work', 'tasks', 'pair', 'search', 'quote', 'calendar', 'authority'],
    },
    { name: 'featuredImage', type: 'upload', relationTo: 'media' },
    {
      name: 'body',
      type: 'richText',
      required: true,
      editor: lexicalEditor({
        features: () => [
          ParagraphFeature(),
          HeadingFeature({ enabledHeadingSizes: ['h2', 'h3'] }),
          BoldFeature(),
          ItalicFeature(),
          LinkFeature(),
          UnorderedListFeature(),
          OrderedListFeature(),
          FixedToolbarFeature(),
          InlineToolbarFeature(),
        ],
      }),
    },
  ],
}
