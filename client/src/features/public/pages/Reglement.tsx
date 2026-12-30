import { RULES } from "@shared/hub-rules";

/** Règlement de l'espace bénévole: the same rules the moderation applies. */
export default function Reglement() {
  return (
    <main lang="fr" dir="ltr" data-theme="light" className="min-h-screen bg-slate-100 px-4 py-16 text-slate-900">
      <article className="mx-auto max-w-2xl space-y-6 rounded-xl bg-white p-6 shadow-sm sm:p-10">
        <h1 className="text-2xl font-bold">Règlement de l'espace bénévole</h1>
        <p className="text-slate-600">En utilisant l'espace bénévole Ftour Bab Rayan, chaque membre s'engage à respecter les règles suivantes.</p>
        <ol className="space-y-4">
          {RULES.map((r, i) => (
            <li key={r.id}>
              <h2 className="font-semibold">{i + 1}. {r.title}</h2>
              <p className="text-slate-700">{r.description}</p>
            </li>
          ))}
        </ol>
        <h2 className="font-semibold">Modération</h2>
        <p className="text-slate-700">Un contenu contraire à ces règles peut être masqué et le compte de son auteur suspendu. Tout membre peut signaler un contenu depuis l'espace.</p>
      </article>
    </main>
  );
}
