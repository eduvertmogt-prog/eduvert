"use client"

import { useEffect, useRef, useState } from "react"

/**
 * The media library: every uploaded image with its alt text and where it is used. Staff pick an image for an image
 * element, a background or a sharing image, or upload a new one (alt text is asked for first). Images in use can't be
 * deleted. Uploads are resized in the browser to at most 2400px wide before upload, so originals stay small (free R2
 * storage) without any paid image service.
 */

interface Media {
  key: string
  src: string
  filename: string
  bytes: number
  alt: string
  width: number | null
  height: number | null
  created_at: string
  by: string | null
  usedIn: { key: string; title: string }[]
}

const MAX_WIDTH = 2400

async function resize(file: File): Promise<{ blob: Blob; width: number; height: number }> {
  if (file.type === "image/gif") return { blob: file, width: 0, height: 0 } // keep animation
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, MAX_WIDTH / bitmap.width)
  if (scale === 1 && file.size < 900_000) return { blob: file, width: bitmap.width, height: bitmap.height }
  const canvas = document.createElement("canvas")
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  const type = file.type === "image/png" ? "image/png" : "image/webp"
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b ?? file), type, 0.86))
  return { blob, width: canvas.width, height: canvas.height }
}

const kb = (bytes: number) => (bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`)

export function MediaLibrary({ onPick, onClose, canDelete }: { onPick?(src: string, alt: string): void; onClose(): void; canDelete: boolean }) {
  const [media, setMedia] = useState<Media[] | null>(null)
  const [error, setError] = useState("")
  const [pending, setPending] = useState<File | null>(null)
  const [alt, setAlt] = useState("")
  const [busy, setBusy] = useState("")
  const [query, setQuery] = useState("")
  const file = useRef<HTMLInputElement>(null)

  const load = async () => {
    const response = await fetch("/edit/api/media", { credentials: "same-origin" })
    const body = (await response.json()) as { media?: Media[]; error?: string }
    if (!response.ok) throw new Error(body.error ?? "Could not load images.")
    setMedia(body.media ?? [])
  }
  useEffect(() => {
    load().catch((e) => setError((e as Error).message))
  }, [])

  const upload = async () => {
    if (!pending) return
    if (alt.trim().length < 3) return setError("Describe the image in a few words first (alt text is read aloud to blind visitors).")
    setBusy("Uploading…")
    setError("")
    try {
      const { blob, width, height } = await resize(pending)
      const form = new FormData()
      const name = blob === pending ? pending.name : pending.name.replace(/\.[a-z0-9]+$/i, blob.type === "image/png" ? ".png" : ".webp")
      form.append("file", new File([blob], name, { type: blob.type || pending.type }))
      form.append("alt", alt.trim())
      if (width) form.append("width", String(width))
      if (height) form.append("height", String(height))
      const response = await fetch("/edit/api/media", { method: "POST", body: form, credentials: "same-origin" })
      const body = (await response.json().catch(() => ({}))) as { src?: string; error?: string }
      if (!response.ok || !body.src) throw new Error(body.error ?? "Upload failed.")
      setPending(null)
      setAlt("")
      await load()
      if (onPick) onPick(body.src, alt.trim())
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy("")
    }
  }

  const call = async (method: "PATCH" | "DELETE", body: Record<string, unknown>) => {
    const response = await fetch("/edit/api/media", { method, body: JSON.stringify(body), headers: { "content-type": "application/json" }, credentials: "same-origin" })
    const out = (await response.json().catch(() => ({}))) as { error?: string }
    if (!response.ok) throw new Error(out.error ?? "That didn't work.")
  }

  const shown = (media ?? []).filter((m) => !query || `${m.filename} ${m.alt}`.toLowerCase().includes(query.toLowerCase()))
  return (
    <div className="vex-modal" role="dialog" aria-modal="true" aria-label="Media library">
      <div className="vex-modal-card wide">
        <div className="vex-modal-head">
          <div>
            <h2>Media library</h2>
            <p className="vex-muted">{onPick ? "Choose an image, or upload a new one." : "Every image uploaded in the editor."}</p>
          </div>
          <button type="button" className="vex-icon light" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <div className="vex-modal-body">
          <div className="vex-upload">
            <input
              ref={file}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              hidden
              onChange={(e) => {
                setPending(e.target.files?.[0] ?? null)
                setError("")
              }}
            />
            <button type="button" className="vex-btn" onClick={() => file.current?.click()}>
              Upload a new image…
            </button>
            {pending ? (
              <>
                <span className="vex-muted">{pending.name}</span>
                <input className="vex-text" placeholder="Describe the image (alt text)" value={alt} maxLength={300} onChange={(e) => setAlt(e.target.value)} />
                <button type="button" className="vex-btn primary" disabled={!!busy} onClick={() => void upload()}>
                  {busy || (onPick ? "Upload and use" : "Upload")}
                </button>
              </>
            ) : null}
            <input className="vex-text vex-search" placeholder="Search images…" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          {error ? <p className="vex-error">{error}</p> : null}
          {!media ? <p className="vex-progress">Loading…</p> : null}
          {media && !media.length ? <p className="vex-muted">No images uploaded yet.</p> : null}
          <ul className="vex-media">
            {shown.map((m) => (
              <li key={m.key}>
                <img src={m.src} alt="" loading="lazy" />
                <input
                  className="vex-text"
                  defaultValue={m.alt}
                  aria-label="Alt text"
                  placeholder="Alt text"
                  onBlur={(e) => e.target.value !== m.alt && void call("PATCH", { key: m.key, alt: e.target.value }).then(load, (err) => setError(err.message))}
                />
                <span className="vex-muted">
                  {m.width && m.height ? `${m.width}×${m.height} · ` : ""}
                  {kb(m.bytes)} · {m.usedIn.length ? `used on ${m.usedIn.map((u) => u.title).join(", ")}` : "not used"}
                </span>
                <span className="vex-buttons">
                  {onPick ? (
                    <button type="button" className="vex-btn small primary" onClick={() => onPick(m.src, m.alt)}>
                      Use this
                    </button>
                  ) : null}
                  {canDelete ? (
                    <button
                      type="button"
                      className="vex-link danger"
                      disabled={m.usedIn.length > 0}
                      title={m.usedIn.length ? "Replace it where it is used first" : "Delete this image"}
                      onClick={() => window.confirm("Delete this image for good?") && void call("DELETE", { key: m.key }).then(load, (err) => setError(err.message))}
                    >
                      Delete
                    </button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}
