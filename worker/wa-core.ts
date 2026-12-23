const TAG = /(^|\s)(?:#mrjar|hey\s+jarvis)(?!\w)[,:]?/i;

export function hasTag(text: string): boolean {
    return TAG.test(text);
}

export function stripTag(text: string): string {
    return text.replace(TAG, "$1").trim();
}

const YES = /^(?:ok\s+)?oui(?:\s+(\d{1,9}))?$/i;
const NO = /^(?:non|annule)(?:\s+(\d{1,9}))?$/i;

/** Réponse de confirmation exacte (texte sans le tag) ; tout le reste vaut null et passe par le modèle. */
export function parseConfirmation(text: string): { verdict: "yes" | "no"; id?: number } | null {
    const t = text.trim().replace(/^(?:mr?\s?jar|jarvis)[\s,:]+/i, "").replace(/[\s!.]+$/, ""); // « Mrjar oui » sans #
    for (const [re, verdict] of [[YES, "yes"], [NO, "no"]] as const) {
        const m = re.exec(t);
        if (!m) continue;
        const id = m[1] === undefined ? undefined : Number(m[1]);
        if (id === 0) return null;
        return id === undefined ? { verdict } : { verdict, id };
    }
    return null;
}

export function normalizePhone(input: string): string {
    const digits = input.split("@")[0].split(":")[0].replace(/\D/g, "");
    if (digits.length < 8) return "";
    // Numéro marocain saisi en local (06/07/05…) : indicatif pays ajouté.
    return /^0[5-7]\d{8}$/.test(digits) ? "212" + digits.slice(1) : digits;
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

// Les textes générés par le modèle ne doivent jamais pouvoir servir de commande : le tag n'y survit pas (seuls les textes serveur le portent).
export const neutralizeTag = (t: string) => t.replace(/#+mrjar/gi, "mrjar").replace(/hey\s+jarvis/gi, "hey-jarvis");
