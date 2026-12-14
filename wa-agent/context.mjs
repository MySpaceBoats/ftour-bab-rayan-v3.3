// Tampon de contexte en mémoire (jamais écrit sur disque ni loggé). Pur, sans I/O.
export const TAG = /(^|\s)#mrjar(?!\w)/i; // identique à worker/wa-core.ts
export const hasTag = (text) => TAG.test(text);

const MAX_TEXTS = 10, MAX_CHARS = 500, MAX_GROUPS = 20;

export function pushContext(buffers, group, text) {
  const buf = buffers.get(group) ?? [];
  buffers.delete(group); buffers.set(group, buf); // Map garde l'ordre d'insertion : le plus ancien groupe est en tête
  buf.push(String(text).slice(0, MAX_CHARS));
  if (buf.length > MAX_TEXTS) buf.shift();
  if (buffers.size > MAX_GROUPS) buffers.delete(buffers.keys().next().value);
}

export const takeContext = (buffers, group) => [...(buffers.get(group) ?? [])];
