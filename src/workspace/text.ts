// Editors and language services use LF without a BOM. Disk writes retain the
// source file's encoding conventions, including edits to unopened documents.
export const normalized = (raw: string) => raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')

export function encode({ original, text }: { original: string; text: string }) {
  return (
    (original.startsWith('\uFEFF') ? '\uFEFF' : '') +
    (original.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text)
  )
}
