export const MAX_AUDIO_BYTES = 4_000_000;
export const MAX_AUDIO_SECONDS = 180;
const MAX_TEXT = 2000;
const MODEL = "@cf/openai/whisper-large-v3-turbo";

/** Déclencheur parlé : un vocal ne réveille Jarvis que si la transcription le nomme. */
// Variantes courantes de Whisper (« Jarvice », « Jarvi », « Jarves »...) incluses.
export const SPOKEN = /\b(?:(?:hey|mr\.?|mister|monsieur)\s*)?jar(?:vis|vice|ves|vi)\b|\bmr\.?\s*jar\b/i;
export const spokenTrigger = (text: string): boolean => SPOKEN.test(text);

/** Taille décodée approximative d'un base64 (sans le décoder). */
export const base64Bytes = (b64: string): number => Math.floor(b64.length * 3 / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);

/** Transcrit un vocal (base64) ; null si échec, vide ou réponse inattendue. */
export async function transcribe(ai: { run(model: string, input: unknown): Promise<unknown> }, base64: string): Promise<string | null> {
    try {
        const r = (await ai.run(MODEL, { audio: base64 })) as { text?: unknown } | null;
        if (!r || typeof r.text !== "string") return null;
        return r.text.trim().slice(0, MAX_TEXT) || null;
    } catch {
        return null;
    }
}
