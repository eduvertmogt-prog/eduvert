import type { CollectionConfig } from 'payload'

export const Users: CollectionConfig = {
  slug: 'users',
  admin: {
    useAsTitle: 'email',
  },
  // API keys let the sites read drafts during preview without a staff password.
  auth: { useAPIKey: true },
  fields: [
    // Email added by default
  ],
}
