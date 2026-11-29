/*
 * Drafts live in sessionStorage, per lead and per kind of input, so a note or an unsaved outcome survives a tap on
 * Call, a refresh or leaving the page. Storage can be unavailable (private mode), so every call is guarded.
 */
const PREFIX = "crm:draft:";

export function draftKey(leadId: string, kind: string): string {
  return `${PREFIX}${leadId}:${kind}`;
}

export function readDraft<T>(key: string): T | null {
  try {
    const raw = window.sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function writeDraft(key: string, value: unknown): void {
  try {
    window.sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Nothing to do: the draft just will not survive.
  }
}

export function clearDraft(key: string): void {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // Ignore.
  }
}

/* "I tapped Call or WhatsApp": the lead page asks how it went when the user comes back. */
const ARMED = "crm:called:";
const ARMED_FOR_MS = 45 * 60 * 1000;

export function armReturnPrompt(leadId: string): void {
  try {
    window.sessionStorage.setItem(`${ARMED}${leadId}`, String(Date.now()));
  } catch {
    // Ignore.
  }
}

/** True once, if a call or WhatsApp was started for this lead recently. */
export function takeReturnPrompt(leadId: string): boolean {
  try {
    const key = `${ARMED}${leadId}`;
    const at = Number(window.sessionStorage.getItem(key));
    window.sessionStorage.removeItem(key);
    return at > 0 && Date.now() - at < ARMED_FOR_MS;
  } catch {
    return false;
  }
}

/** Signing out clears every unsent note and outcome, so the next person on this browser does not see them. */
export function clearAllDrafts(): void {
  try {
    const keys: string[] = [];
    for (let index = 0; index < window.sessionStorage.length; index += 1) {
      const key = window.sessionStorage.key(index);
      if (key && (key.startsWith(PREFIX) || key.startsWith(ARMED))) keys.push(key);
    }
    for (const key of keys) window.sessionStorage.removeItem(key);
  } catch {
    // Nothing to clear.
  }
}
