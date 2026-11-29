/**
 * WhatsApp glyph: a round speech bubble with a handset inside, drawn as an outline to match the other stroke icons.
 * Inline SVG so it needs no dependency; it takes its colour from the text colour (the CRM uses --ok).
 */
export function WhatsAppIcon({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`shrink-0 ${className}`}>
      <path d="M12 3a9 9 0 0 0-7.8 13.5L3 21l4.65-1.15A9 9 0 1 0 12 3Z" />
      <path d="M9.1 8.3c-.35.95.15 2.3 1.45 3.8 1.25 1.4 2.6 2.1 3.7 2.2.85.05 1.35-.45 1.45-1.05l-1.8-1-.9.8c-.85-.3-1.7-1.1-2.2-2l.8-.95-.85-1.85c-.5-.1-1.2.4-1.65 1.05Z" />
    </svg>
  );
}
