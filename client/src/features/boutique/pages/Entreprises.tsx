import { useEffect, useState, type FormEvent } from "react";
import { Link } from "wouter";
import Footer from "@/components/Footer";
import HomeGallerySlider from "@/features/public/components/HomeGallerySlider";
import { mediaUrl } from "@/lib/media";
import { COMMUNITY_URL } from "@/lib/subdomain-location";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FileText, Gift, Globe, Heart } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";

const fr = {
  title: "Entreprises et Partenaires",
  desc: "Coffrets solidaires en quantité pour vos équipes, clients et partenaires.",
  cta: "Voir les offres",
  heroTitle: "Offrez un Ramadan qui a du sens",
  hero: "Des coffrets pour vos équipes, clients et partenaires. Les bénéfices reviennent à l'association Bab Rayan, pour les actions en faveur des enfants.",
  ask: "Commander maintenant",
  why: [
    ["Un cadeau solidaire", "Chaque commande finance les actions de Bab Rayan en faveur des enfants."],
    ["Trois coffrets", "Gourmand, Ramadan ou Solidaire : panachez selon vos destinataires."],
    ["Sur devis", "Quantité, date et remise des coffrets sont convenues avec vous."],
  ],
  offers: "Nos coffrets",
  empty: "Les offres arrivent bientôt. Contactez-nous.",
  unit: "DH l'unité",
  how: "Comment commander",
  steps: ["Choisissez vos quantités", "Recevez votre devis", "Validez la date et la remise"],
  company: "Entreprise",
  contact: "Nom du contact",
  email: "E-mail professionnel",
  phone: "Téléphone",
  date: "Date souhaitée",
  delivery: "Récupération des coffrets",
  pickup: "Je récupère sur place",
  ship: "Je me fais livrer",
  address: "Adresse de livraison",
  qty: "Quantité",
  total: "Estimation indicative",
  send: "Envoyer ma demande",
  sending: "Envoi…",
  needQty: "Indiquez une quantité pour au moins un coffret.",
  sent: "Merci, votre demande est enregistrée. Notre équipe vous recontactera.",
  error: "L'envoi a échoué. Écrivez-nous à contact@ftourbabrayan.ma.",
  proofTitle: "Votre cadeau s'inscrit dans une action réelle",
  teamTitle: "Une équipe engagée derrière chaque coffret",
  teamBody: "Organisateurs et bénévoles de Ftour Bab Rayan font vivre l'opération.",
  moreTitle: "Allez plus loin avec nous",
  more: ["Associez votre entreprise à l'édition comme partenaire.", "Soutenez directement l'action par un don.", "Mobilisez vos collaborateurs comme bénévoles."],
};

export const ENTREPRISES_TEXT: Record<string, typeof fr> = {
  fr,
  en: {
    title: "Companies and Partners",
    desc: "Solidarity gift boxes in bulk for your teams, clients and partners.",
    cta: "See offers",
    heroTitle: "Give a Ramadan gift that matters",
    hero: "Gift boxes for your teams, clients and partners. Profits go to the Bab Rayan association, for its work with children.",
    ask: "Order now",
    why: [
      ["A solidarity gift", "Every order funds Bab Rayan's work with children."],
      ["Three boxes", "Gourmand, Ramadan or Solidaire: mix them to suit your recipients."],
      ["On quotation", "Quantity, date and handover are agreed with you."],
    ],
    offers: "Our boxes",
    empty: "Offers coming soon. Contact us.",
    unit: "DH each",
    how: "How to order",
    steps: ["Choose your quantities", "Receive your quote", "Confirm the date and handover"],
    company: "Company",
    contact: "Contact name",
    email: "Work email",
    phone: "Phone",
    date: "Preferred date",
    delivery: "Getting your boxes",
    pickup: "I will pick them up",
    ship: "Deliver them to me",
    address: "Delivery address",
    qty: "Quantity",
    total: "Indicative estimate",
    send: "Send my request",
    sending: "Sending…",
    needQty: "Enter a quantity for at least one box.",
    sent: "Thank you, your request is saved. Our team will get back to you.",
    error: "Sending failed. Email us at contact@ftourbabrayan.ma.",
    proofTitle: "Your gift is part of real action",
    teamTitle: "A committed team behind every box",
    teamBody: "Ftour Bab Rayan's organisers and volunteers run the operation.",
    moreTitle: "Go further with us",
    more: ["Join the edition as a partner company.", "Support the work directly with a donation.", "Bring your staff in as volunteers."],
  },
  ar: {
    title: "الشركات والشركاء",
    desc: "علب تضامنية بالجملة لفرقكم وزبنائكم وشركائكم.",
    cta: "اطلعوا على العروض",
    heroTitle: "أهدوا رمضان له معنى",
    hero: "علب هدايا لفرقكم وزبنائكم وشركائكم. تعود الأرباح إلى جمعية باب ريان لفائدة الأطفال.",
    ask: "اطلبوا الآن",
    why: [
      ["هدية تضامنية", "كل طلب يمول أعمال باب ريان لفائدة الأطفال."],
      ["ثلاث علب", "اختاروا ونوعوا حسب المستفيدين."],
      ["حسب عرض أثمان", "نتفق معكم على الكمية والتاريخ والتسليم."],
    ],
    offers: "علبنا",
    empty: "العروض قريباً. اتصلوا بنا.",
    unit: "درهم للوحدة",
    how: "كيف تطلبون",
    steps: ["اختاروا الكميات", "توصلوا بعرض الأثمان", "أكدوا التاريخ والتسليم"],
    company: "الشركة",
    contact: "اسم المسؤول",
    email: "البريد الإلكتروني المهني",
    phone: "الهاتف",
    date: "التاريخ المطلوب",
    delivery: "استلام العلب",
    pickup: "أستلمها بنفسي",
    ship: "أريد التوصيل",
    address: "عنوان التوصيل",
    qty: "الكمية",
    total: "تقدير أولي",
    send: "أرسلوا الطلب",
    sending: "جار الإرسال…",
    needQty: "حددوا كمية لعلبة واحدة على الأقل.",
    sent: "شكراً، تم تسجيل طلبكم. سيتصل بكم فريقنا.",
    error: "تعذر الإرسال. راسلونا على contact@ftourbabrayan.ma.",
    proofTitle: "هديتكم جزء من عمل ميداني حقيقي",
    teamTitle: "فريق ملتزم وراء كل علبة",
    teamBody: "منظمو ومتطوعو فطور باب ريان يسهرون على العملية.",
    moreTitle: "اذهبوا أبعد معنا",
    more: ["انضموا إلى الدورة كشركاء.", "ادعموا العمل مباشرة بتبرع.", "أشركوا موظفيكم كمتطوعين."],
  },
};

const card = "bg-[#6B3643] rounded-2xl border border-[#F2E9D3]/10";
const field = "bg-transparent border-[#F2E9D3]/30 text-[#F2E9D3]";
const heading = "text-3xl md:text-4xl font-bold mb-10 text-center";
const caveat = { fontFamily: "Caveat, cursive" };

export default function Entreprises() {
  const { t, dir, lang, setLang, languages } = useI18n();
  const text = ENTREPRISES_TEXT[lang] ?? fr;
  // Offers = active pastry products in category "Coffret", managed from the admin catalogue.
  const { data, isLoading } = trpc.catalogProducts.listPublic.useQuery({ productType: "patisserie" });
  const offers = (data ?? []).filter((p: any) => p.category?.trim().toLowerCase() === "coffret");

  const [qty, setQty] = useState<Record<number, number>>({});
  const [form, setForm] = useState({ companyName: "", contactName: "", email: "", phone: "", date: "", address: "" });
  const [missing, setMissing] = useState(false);
  const [ship, setShip] = useState(false);
  const lead = trpc.partnerLeads.create.useMutation();

  useEffect(() => {
    document.title = `${text.title} | Ftour Bab Rayan`;
  }, [text.title]);

  const setCount = (id: number, n: number) =>
    setQty(prev => ({ ...prev, [id]: Math.min(10000, Math.max(0, Math.floor(n || 0))) }));

  const stepper = (p: any) => (
    <div className="flex items-center rounded-full border border-current/30" dir="ltr">
      <button type="button" className="h-10 w-10 text-xl" aria-label={`${text.qty} ${p.name} -1`} onClick={() => setCount(p.id, (qty[p.id] ?? 0) - 1)}>−</button>
      <input
        type="number" min={0} max={10000} inputMode="numeric" aria-label={`${text.qty} ${p.name}`}
        className="w-14 bg-transparent text-center font-bold [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
        value={qty[p.id] ?? 0}
        onChange={e => setCount(p.id, Number(e.target.value))}
      />
      <button type="button" className="h-10 w-10 text-xl" aria-label={`${text.qty} ${p.name} +1`} onClick={() => setCount(p.id, (qty[p.id] ?? 0) + 1)}>+</button>
    </div>
  );

  const chosen = offers.filter((p: any) => qty[p.id] > 0);
  const total = chosen.reduce((sum: number, p: any) => sum + Number(p.price) * qty[p.id], 0);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    // No offer published yet: the request still goes through so the team can call back.
    if (offers.length > 0 && chosen.length === 0) return setMissing(true);
    setMissing(false);
    const { date, address, ...who } = form;
    lead.mutate({
      ...who,
      partnershipType: "coffrets-entreprises",
      source: "entreprises",
      locale: lang,
      message: [
        ...chosen.map((p: any) => `${p.name} : ${qty[p.id]} x ${p.price} DH`),
        total > 0 ? `Estimation : ${total} DH` : "",
        date ? `Date souhaitée : ${date}` : "",
        ship ? `Livraison : ${address.trim()}` : "Retrait sur place",
      ].filter(Boolean).join("\n"),
    });
  };

  const input = (key: keyof typeof form, label: string, props: React.ComponentProps<"input"> = {}) => (
    <label className="block text-sm text-[#E6DCC3] space-y-1">
      <span>{label}</span>
      <Input {...props} className={field} value={form[key]} onChange={e => setForm(prev => ({ ...prev, [key]: e.target.value }))} />
    </label>
  );

  return (
    <div className="min-h-screen flex flex-col bg-[#864654]" dir={dir}>
      {/* Landing page: no site menu, its entries are used as funnel arguments below. */}
      <header className="sticky top-0 z-50 bg-[#6B3643] border-b border-[#F2E9D3]/20">
        <div className="container flex h-16 items-center justify-between gap-3">
          <Link href={`/${lang}`} className="text-lg font-bold text-[#F2E9D3]" style={caveat}>{t.home.heroTitle}</Link>
          <div className="flex items-center gap-1">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className="flex h-10 w-10 items-center justify-center rounded-full text-[#CDBB8A] hover:text-[#F2E9D3]" aria-label={t.topMenu.language} title={t.topMenu.language}>
                  <Globe className="h-5 w-5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align={dir === "rtl" ? "start" : "end"} className="bg-[#6B3643] border-[#F2E9D3]/20">
                {languages.map(l => (
                  <DropdownMenuItem key={l.code} onClick={() => setLang(l.code)} className={`cursor-pointer text-[#F2E9D3] ${lang === l.code ? "bg-[#864654]" : ""}`}>
                    {l.nativeName}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <Button asChild size="sm" className="hidden sm:inline-flex ms-2 rounded-full bg-[#CDBB8A] text-[#4F2631] hover:bg-[#F2E9D3]">
              <a href="#devis">{text.ask}</a>
            </Button>
          </div>
        </div>
      </header>
      <main className="flex-1">
        <section className="bg-gradient-to-br from-[#4F2631] via-[#6B3643] to-[#864654] py-16 md:py-24">
          <div className={`container grid items-center gap-12 ${offers.some((p: any) => p.image) ? "lg:grid-cols-2" : "text-center"}`}>
            <div>
              <p className="text-sm font-semibold uppercase tracking-widest text-[#CDBB8A]">{text.title}</p>
              <h1 className="text-5xl md:text-7xl font-bold leading-tight text-[#F2E9D3] my-4" style={caveat}>{text.heroTitle}</h1>
              <p className={`text-lg text-[#E6DCC3] max-w-xl leading-relaxed mx-auto ${offers.some((p: any) => p.image) ? "lg:mx-0" : ""}`}>{text.hero}</p>
              <Button asChild size="lg" className="mt-8 rounded-full px-8 bg-[#CDBB8A] text-[#4F2631] hover:bg-[#F2E9D3]">
                <a href="#coffrets">{text.ask}</a>
              </Button>
            </div>
            {offers.some((p: any) => p.image) && (
              <div className="grid grid-cols-3 gap-3" aria-hidden="true">
                {offers.filter((p: any) => p.image).slice(0, 3).map((p: any, i: number) => (
                  <img key={p.id} src={p.image} alt="" className={`h-64 md:h-80 w-full rounded-2xl object-cover shadow-2xl ${i === 1 ? "translate-y-6" : ""}`} />
                ))}
              </div>
            )}
          </div>
        </section>

        <section className="bg-[#4F2631] py-10">
          <div className="container grid gap-8 md:grid-cols-3">
            {text.why.map(([title, body], i) => {
              const Icon = [Heart, Gift, FileText][i];
              return (
                <div key={title} className="flex gap-4">
                  <Icon className="h-7 w-7 shrink-0 text-[#CDBB8A]" aria-hidden="true" />
                  <div>
                    <h2 className="font-bold text-[#F2E9D3]">{title}</h2>
                    <p className="text-sm text-[#E6DCC3]">{body}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="py-16 md:py-20">
          <div className="container grid items-center gap-10 md:grid-cols-2">
            <div>
              <p className="text-sm font-semibold uppercase tracking-widest text-[#CDBB8A]">{t.nav.event}</p>
              <h2 className="text-3xl md:text-4xl font-bold text-[#F2E9D3] my-4" style={caveat}>{text.proofTitle}</h2>
              <p className="text-[#E6DCC3] leading-relaxed">{t.home.aboutDescription}</p>
              <div className="mt-6 flex gap-6 text-sm text-[#CDBB8A] underline">
                <Link href={`/${lang}/evenement`}>{t.nav.event}</Link>
                <Link href={`/${lang}/galerie`}>{t.nav.gallery}</Link>
              </div>
            </div>
            <div className="aspect-[4/3] overflow-hidden rounded-2xl">
              <HomeGallerySlider fallback={<img src={mediaUrl("Images siteweb/WhatsApp Image 2026-02-16 at 10.17.55.jpeg")} alt="Ftour Bab Rayan" className="h-full w-full object-cover" />} />
            </div>
          </div>
        </section>

        <section id="coffrets" className="bg-[#F7F1E3] py-20 text-[#4F2631] scroll-mt-16">
          <div className="container">
            <h2 className={heading} style={caveat}>{text.offers}</h2>
            {!isLoading && offers.length === 0 && <p className="text-center">{text.empty}</p>}
            <div className="grid gap-8 md:grid-cols-3">
              {offers.map((p: any) => (
                <article key={p.id} className={`group flex flex-col overflow-hidden rounded-2xl bg-white shadow-md transition hover:-translate-y-1 hover:shadow-xl ${qty[p.id] > 0 ? "ring-2 ring-[#864654]" : ""}`}>
                  {p.image && (
                    <div className="aspect-[4/3] overflow-hidden">
                      <img src={p.image} alt={p.name} loading="lazy" className="h-full w-full object-cover transition duration-500 group-hover:scale-105" />
                    </div>
                  )}
                  <div className="p-6 flex-1 flex flex-col gap-3">
                    <h3 className="text-xl font-bold">{p.name}</h3>
                    <p className="text-sm text-[#6B5358] flex-1">{p.description}</p>
                    <div className="flex items-center justify-between gap-3 border-t border-[#4F2631]/10 pt-4">
                      <p className="text-2xl font-bold">{p.price} <span className="text-sm font-medium">{text.unit}</span></p>
                      {stepper(p)}
                    </div>
                  </div>
                </article>
              ))}
            </div>
            {total > 0 && (
              <div className="mt-10 flex flex-wrap items-center justify-center gap-4">
                <p className="text-xl font-bold">{text.total} : {total} DH</p>
                <Button asChild size="lg" className="rounded-full px-8 bg-[#864654] text-[#F2E9D3] hover:bg-[#6B3643]">
                  <a href="#devis">{text.ask}</a>
                </Button>
              </div>
            )}
          </div>
        </section>

        <section className="py-16 bg-[#6B3643]">
          <div className="container">
            <h2 className={`${heading} text-[#F2E9D3]`} style={caveat}>{text.how}</h2>
            <ol className="grid gap-8 md:grid-cols-3 text-center">
              {text.steps.map((step, i) => (
                <li key={step} className="text-[#E6DCC3]">
                  <span className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[#CDBB8A] text-2xl font-bold text-[#4F2631]">{i + 1}</span>
                  {step}
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="container pt-16 text-center">
          <h2 className="text-2xl md:text-3xl font-bold text-[#F2E9D3]" style={caveat}>{text.teamTitle}</h2>
          <p className="mt-2 text-[#E6DCC3]">{text.teamBody}</p>
          <Link href={`/${lang}/equipe-ftour`} className="mt-3 inline-block text-sm text-[#CDBB8A] underline">{t.nav.team}</Link>
        </section>

        <section id="devis" className="container py-20 max-w-2xl scroll-mt-24">
          <h2 className={`${heading} text-[#F2E9D3]`} style={caveat}>{text.ask}</h2>
          {lead.isSuccess ? (
            <p role="status" className={`${card} p-8 text-center text-[#F2E9D3]`}>{text.sent}</p>
          ) : (
            <form onSubmit={submit} className={`${card} p-6 md:p-8 space-y-4`}>
              {offers.map((p: any) => (
                <div key={p.id} className="flex items-center justify-between gap-4 text-[#F2E9D3]">
                  <span>{p.name}</span>
                  {stepper(p)}
                </div>
              ))}
              {total > 0 && <p className="text-[#CDBB8A] font-bold">{text.total} : {total} DH</p>}
              <div className="grid gap-4 md:grid-cols-2">
                {input("companyName", text.company, { required: true, minLength: 2, autoComplete: "organization" })}
                {input("contactName", text.contact, { required: true, minLength: 2, autoComplete: "name" })}
                {input("email", text.email, { required: true, type: "email", autoComplete: "email" })}
                {input("phone", text.phone, { type: "tel", autoComplete: "tel" })}
              </div>
              {input("date", text.date, { type: "date" })}
              <fieldset className="space-y-2 text-sm text-[#E6DCC3]">
                <legend className="mb-2">{text.delivery}</legend>
                {[false, true].map(value => (
                  <label key={String(value)} className="flex items-center gap-2">
                    <input type="radio" name="delivery" className="accent-[#CDBB8A]" checked={ship === value} onChange={() => setShip(value)} />
                    {value ? text.ship : text.pickup}
                  </label>
                ))}
              </fieldset>
              {ship && input("address", text.address, { required: true, minLength: 5, autoComplete: "street-address" })}
              {missing && <p role="alert" className="text-[#F2E9D3]">{text.needQty}</p>}
              {lead.isError && <p role="alert" className="text-[#F2E9D3]">{text.error}</p>}
              <Button type="submit" disabled={lead.isPending} className="w-full bg-[#CDBB8A] text-[#6B3643] hover:bg-[#F2E9D3]">
                {lead.isPending ? text.sending : text.send}
              </Button>
            </form>
          )}
          <p className="mt-6 text-center text-[#CDBB8A]">
            <a className="underline" href="mailto:contact@ftourbabrayan.ma">contact@ftourbabrayan.ma</a>
            {" · "}
            <a className="underline" href="tel:+212666690534" dir="ltr">{t.topMenu.phone}</a>
          </p>
        </section>

        <section className="bg-[#4F2631] py-16">
          <div className="container">
            <h2 className={`${heading} text-[#F2E9D3]`} style={caveat}>{text.moreTitle}</h2>
            <div className="grid gap-6 md:grid-cols-3">
              {[
                ["devenir-partenaire", t.cta.partner],
                ["dons", t.cta.donate],
                ["benevole", t.cta.volunteer],
              ].map(([path, label], i) => (
                <div key={path} className={`${card} flex flex-col items-center gap-4 p-6 text-center`}>
                  <p className="flex-1 text-[#E6DCC3]">{text.more[i]}</p>
                  <Button asChild variant="outline" className="rounded-full border-[#CDBB8A] bg-transparent text-[#CDBB8A] hover:bg-[#CDBB8A] hover:text-[#4F2631]">
                    <Link href={`/${lang}/${path}`}>{label}</Link>
                  </Button>
                </div>
              ))}
            </div>
            <div className="mt-8 flex justify-center gap-6 text-sm text-[#CDBB8A] underline">
              <Link href={`/${lang}/commerce-solidaire`}>{t.nav.commerceSolidaire}</Link>
              <a href={COMMUNITY_URL}>Community Space</a>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}
