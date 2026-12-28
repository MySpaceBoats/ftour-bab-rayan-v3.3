// Un seul Jarvis, plusieurs projets : JARVIS_PROJECTS = {"ftour": {"name": "Ftour Bab Rayan", "repos": ["MySpaceBoats/ftour-bab-rayan-v3.3"], "default": true}, "bm": {...}}.
// Le projet actif d'une commande est choisi par un préfixe « @alias » (sinon le projet par défaut) : il cadre la mémoire, les coûts publiés et les dépôts proposés.
export type Project = { key: string; name: string; repos: string[] };
export type ProjectEnv = { JARVIS_PROJECTS?: string; JARVIS_PROJECT?: string };

export function projectsOf(env: ProjectEnv): Project[] {
    try {
        const o = JSON.parse(env.JARVIS_PROJECTS || "{}") as Record<string, { name?: string; repos?: string[]; default?: boolean }>;
        return Object.entries(o).map(([key, v]) => ({ key: key.toLowerCase(), name: String(v?.name || key).slice(0, 60), repos: Array.isArray(v?.repos) ? v.repos.map(String).slice(0, 10) : [], ...(v?.default ? { def: true } : {}) } as Project & { def?: boolean }));
    } catch { return []; }
}

/** Projet de la commande + texte sans le préfixe « @alias ». Sans configuration : un projet unique (JARVIS_PROJECT, défaut « Ftour Bab Rayan »). */
export function resolveProject(env: ProjectEnv, text: string): { project: Project; text: string; others: Project[] } {
    const all = projectsOf(env) as (Project & { def?: boolean })[];
    if (!all.length) return { project: { key: "default", name: env.JARVIS_PROJECT || "Ftour Bab Rayan", repos: [] }, text, others: [] };
    const m = /^\s*@([\w-]{1,30})\s+/.exec(text), hit = m && all.find(p => p.key === m[1].toLowerCase());
    const project = hit ?? all.find(p => p.def) ?? all[0];
    return { project, text: hit ? text.slice(m![0].length) : text, others: all.filter(p => p.key !== project.key) };
}
