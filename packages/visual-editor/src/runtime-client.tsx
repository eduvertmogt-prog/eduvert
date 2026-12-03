"use client"

import { createContext, use, type ReactNode } from "react"
import type { PageDoc } from "./schema"

/**
 * Editor runtime for client components (resolved from `virtual:ve-runtime` outside the React Server environment).
 * `VePage` wraps the page in this provider, so client components render exactly the same text as the server.
 */
const VeDoc = createContext<PageDoc | null>(null)

export function VeProvider({ doc, children }: { doc: PageDoc | null; children: ReactNode }) {
  return <VeDoc.Provider value={doc}>{children}</VeDoc.Provider>
}

const read = (): PageDoc | null => {
  try {
    return use(VeDoc)
  } catch {
    // Called outside rendering (an event handler): fall back to the coded content.
    return null
  }
}

export const __veT = (id: string): string | undefined => read()?.elements[id]?.text
export const __veSrc = <T,>(id: string, value: T): T | string => read()?.elements[id]?.src ?? value
export const __veAlt = <T,>(id: string, value: T): T | string => read()?.elements[id]?.alt ?? value
export const __veSet = <T,>(id: string, value: T): T | undefined => (read()?.elements[id]?.src ? undefined : value)
