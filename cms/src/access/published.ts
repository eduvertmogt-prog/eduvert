import type { Access } from 'payload'

/** Anonymous readers (the public sites) only ever see published documents. */
export const publishedOrAuthenticated: Access = ({ req }) => {
  if (req.user) return true
  return { _status: { equals: 'published' } }
}

export const authenticated: Access = ({ req }) => Boolean(req.user)
