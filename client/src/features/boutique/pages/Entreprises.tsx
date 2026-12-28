import { Link } from "wouter";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";

const fr = {
  title: "Entreprises et Partenaires",
  desc: "Coffrets solidaires en quantité pour vos équipes, clients et partenaires.",
  cta: "Voir les offres",
  quote: "Commandes en gros sur devis : indiquez le coffret, la quantité et la date souhaitée.",
  ask: "Demander un devis",
  empty: "Les offres arrivent bientôt. Contactez-nous.",
  unit: "DH l'unité",
  back: "Commerce Solidaire",
};

export const ENTREPRISES_TEXT: Record<string, typeof fr> = {
  fr,
  en: {
    title: "Companies and Partners",
    desc: "Solidarity gift boxes in bulk for your teams, clients and partners.",
    cta: "See offers",
    quote: "Bulk orders on quotation: tell us the box, the quantity and the date you need.",
    ask: "Request a quote",
    empty: "Offers coming soon. Contact us.",
    unit: "DH each",
    back: "Solidarity shop",
  },
  ar: {
    title: "الشركات والشركاء",
    desc: "علب تضامنية بالجملة لفرقكم وزبنائكم وشركائكم.",
    cta: "اطلعوا على العروض",
    quote: "الطلبات بالجملة حسب عرض أثمان: حددوا العلبة والكمية والتاريخ المطلوب.",
    ask: "اطلبوا عرض أثمان",
    empty: "العروض قريباً. اتصلوا بنا.",
    unit: "درهم للوحدة",
    back: "التجارة التضامنية",
  },
};

export default function Entreprises() {
  const { t, dir, lang } = useI18n();
  const text = ENTREPRISES_TEXT[lang] ?? fr;
  // Offers = active pastry products in category "Coffret", managed from the admin catalogue.
  const { data, isLoading } = trpc.catalogProducts.listPublic.useQuery({ productType: "patisserie" });
  const offers = (data ?? []).filter((p: any) => p.category?.trim().toLowerCase() === "coffret");
  const mailto = (subject: string) =>
    `mailto:contact@ftourbabrayan.ma?subject=${encodeURIComponent(subject)}`;

  return (
    <div className="min-h-screen flex flex-col bg-[#864654]" dir={dir}>
      <Navbar />
      <main className="flex-1 container py-16 text-center">
        <Link href={`/${lang}/commerce-solidaire`} className="text-[#CDBB8A] underline">{text.back}</Link>
        <h1 className="text-4xl md:text-5xl font-bold text-[#F2E9D3] my-4" style={{ fontFamily: "Caveat, cursive" }}>
          {text.title}
        </h1>
        <p className="text-[#E6DCC3] max-w-2xl mx-auto">{text.quote}</p>
        <p className="mt-3 text-[#CDBB8A]">
          <a className="underline" href="mailto:contact@ftourbabrayan.ma">contact@ftourbabrayan.ma</a>
          {" · "}
          <a className="underline" href="tel:+212666690534" dir="ltr">{t.topMenu.phone}</a>
        </p>

        {!isLoading && offers.length === 0 && <p className="mt-10 text-[#E6DCC3]">{text.empty}</p>}
        <div className="grid gap-8 md:grid-cols-3 mt-10">
          {offers.map((p: any) => (
            <div key={p.id} className="flex flex-col bg-[#6B3643] rounded-lg overflow-hidden border border-[#F2E9D3]/10">
              {p.image && <img src={p.image} alt={p.name} className="h-56 w-full object-cover" />}
              <div className="p-6 space-y-3 flex-1 flex flex-col">
                <h2 className="text-lg font-bold text-[#F2E9D3]">{p.name}</h2>
                <p className="text-sm text-[#E6DCC3] flex-1">{p.description}</p>
                <p className="text-2xl font-bold text-[#F2E9D3]">{p.price} {text.unit}</p>
                <Button asChild className="bg-[#CDBB8A] text-[#6B3643] hover:bg-[#F2E9D3]">
                  <a href={mailto(`${text.ask} : ${p.name}`)}>{text.ask}</a>
                </Button>
              </div>
            </div>
          ))}
        </div>
      </main>
      <Footer />
    </div>
  );
}
