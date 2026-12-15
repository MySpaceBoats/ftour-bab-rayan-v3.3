import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { pmCall, type PmData } from "./pm-api";

/** Charge les données PM et expose act() (POST puis rechargement, toast d'erreur). */
export function usePm() {
    const [data, setData] = useState<PmData | null>(null);
    const [busy, setBusy] = useState(false);
    const mounted = useRef(true);

    const load = useCallback(async () => {
        try {
            const d = await pmCall("GET");
            if (mounted.current) setData(d);
        } catch (e) {
            if (mounted.current) toast.error(e instanceof Error ? e.message : "Erreur");
        }
    }, []);

    useEffect(() => { mounted.current = true; void load(); return () => { mounted.current = false; }; }, [load]);

    async function act(body: Record<string, unknown>, ok?: string): Promise<boolean> {
        setBusy(true);
        try {
            await pmCall("POST", body);
            if (ok) toast.success(ok);
            await load();
            return true;
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "Erreur");
            return false;
        } finally {
            if (mounted.current) setBusy(false);
        }
    }
    return { data, busy, act };
}
