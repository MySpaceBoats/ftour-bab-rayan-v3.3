const TAG = /(^|\s)#mrjarvis(?!\w)/i;

export function hasTag(text: string): boolean {
    return TAG.test(text);
}

export function stripTag(text: string): string {
    return text.replace(TAG, "$1").trim();
}

export function normalizePhone(input: string): string {
    const digits = input.split("@")[0].split(":")[0].replace(/\D/g, "");
    return digits.length >= 8 ? digits : "";
}

export function phoneFromJid(jid: string): string {
    return jid.endsWith("@s.whatsapp.net") ? normalizePhone(jid) : "";
}

export function dailyCap(lineDays: number, max = 60): number {
    return Math.min(max, 15 + 3 * lineDays);
}

export function typingMs(text: string): number {
    return Math.min(6000, 800 + 40 * text.length);
}

function b64ToBytes(b64: string): Uint8Array {
    return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
}

function bytesToB64(bytes: Uint8Array): string {
    let s = "";
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s);
}

function importKey(keyB64: string): Promise<CryptoKey> {
    return crypto.subtle.importKey("raw", b64ToBytes(keyB64), "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function sealSession(keyB64: string, plain: string): Promise<string> {
    const key = await importKey(keyB64);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain)));
    const out = new Uint8Array(iv.length + ct.length);
    out.set(iv);
    out.set(ct, iv.length);
    return bytesToB64(out);
}

export async function openSession(keyB64: string, sealed: string): Promise<string> {
    const key = await importKey(keyB64);
    const data = b64ToBytes(sealed);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: data.slice(0, 12) }, key, data.slice(12));
    return new TextDecoder().decode(pt);
}
