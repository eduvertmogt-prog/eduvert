"use client"

import { createContext, use, type ReactNode } from "react"
import { autoAttrs } from "./runtime-attrs"
import type { PageDoc } from "./schema"

/**
 * Editor runtime for client components (resolved from `virtual:ve-runtime` outside the React Server environment).
 * `VePage` wraps the page in this provider, so client components render exactly the same text as the server.
 */
const VeDoc = createContext<{ doc: PageDoc | null; editing: boolean }>({ doc: null, editing: false })

export function VeProvider({ doc, editing = false, children }: { doc: PageDoc | null; editing?: boolean; children: ReactNode }) {
  return <VeDoc.Provider value={{ doc, editing }}>{children}</VeDoc.Provider>
}

const state = (): { doc: PageDoc | null; editing: boolean } => {
  try {
    return use(VeDoc)
  } catch {
    // Called outside rendering (an event handler): fall back to the coded content.
    return { doc: null, editing: false }
  }
}
const read = () => state().doc

export const __veA = (id: string, text?: string, kind?: string) => autoAttrs(state(), id, text, kind)

export const __veT = (id: string): string | undefined => read()?.elements[id]?.text
export const __veSrc = <T,>(id: string, value: T): T | string => read()?.elements[id]?.src ?? value
export const __veAlt = <T,>(id: string, value: T): T | string => read()?.elements[id]?.alt ?? value
export const __veSet = <T,>(id: string, value: T): T | undefined => (read()?.elements[id]?.src ? undefined : value)

/** The site-wide document (header and footer), for components the build plugin marks as shared (see VeShared). */
const SharedDoc = createContext<{ doc: PageDoc | null; editing: boolean }>({ doc: null, editing: false })

export function VeSharedProvider({ doc, editing = false, children }: { doc: PageDoc | null; editing?: boolean; children: ReactNode }) {
  return <SharedDoc.Provider value={{ doc, editing }}>{children}</SharedDoc.Provider>
}

const sharedState = (): { doc: PageDoc | null; editing: boolean } => {
  try {
    return use(SharedDoc)
  } catch {
    return { doc: null, editing: false }
  }
}
export const __veSA = (id: string, text?: string, kind?: string) => autoAttrs(sharedState(), id, text, kind)
export const __veST = (id: string): string | undefined => sharedState().doc?.elements[id]?.text
export const __veSSrc = <T,>(id: string, value: T): T | string => sharedState().doc?.elements[id]?.src ?? value
export const __veSAlt = <T,>(id: string, value: T): T | string => sharedState().doc?.elements[id]?.alt ?? value
export const __veSSet = <T,>(id: string, value: T): T | undefined => (sharedState().doc?.elements[id]?.src ? undefined : value)
