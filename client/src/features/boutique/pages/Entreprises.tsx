import { useEffect, useState, type FormEvent } from "react";
import { Link } from "wouter";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FileText, Gift, Heart } from "lucide-react";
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
  message: "Précisions (personnalisation, livraison…)",
  qty: "Quantité",
  total: "Estimation indicative",
  send: "Envoyer ma demande",
  sending: "Envoi…",
  needQty: "Indiquez une quantité pour au moins un coffret, ou décrivez votre besoin.",
  sent: "Merci, votre demande est enregistrée. Notre équipe vous recontactera.",
  error: "L'envoi a échoué. Écrivez-nous à contact@ftourbabrayan.ma.",
  back: "Commerce Solidaire",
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
    message: "Details (customisation, delivery…)",
    qty: "Quantity",
    total: "Indicative estimate",
    send: "Send my request",
    sending: "Sending…",
    needQty: "Enter a quantity for at least one box, or describe what you need.",
    sent: "Thank you, your request is saved. Our team will get back to you.",
    error: "Sending failed. Email us at contact@ftourbabrayan.ma.",
    back: "Solidarity shop",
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
    message: "تفاصيل (تخصيص، توصيل…)",
    qty: "الكمية",
    total: "تقدير أولي",
    send: "أرسلوا الطلب",
    sending: "جار الإرسال…",
    needQty: "حددوا كمية لعلبة واحدة على الأقل أو صفوا حاجتكم.",
    sent: "شكراً، تم تسجيل طلبكم. سيتصل بكم فريقنا.",
    error: "تعذر الإرسال. راسلونا على contact@ftourbabrayan.ma.",
    back: "التجارة التضامنية",
  },
};

const card = "bg-[#6B3643] rounded-2xl border border-[#F2E9D3]/10";
const field = "bg-transparent border-[#F2E9D3]/30 text-[#F2E9D3]";
const heading = "text-3xl md:text-4xl font-bold mb-10 text-center";
const caveat = { fontFamily: "Caveat, cursive" };

export default function Entreprises() {
  const { t, dir, lang } = useI18n();
  const text = ENTREPRISES_TEXT[lang] ?? fr;
  // Offers = active pastry products in category "Coffret", managed from the admin catalogue.
  const { data, isLoading } = trpc.catalogProducts.listPublic.useQuery({ productType: "patisserie" });
  const offers = (data ?? []).filter((p: any) => p.category?.trim().toLowerCase() === "coffret");

  const [qty, setQty] = useState<Record<number, number>>({});
  const [form, setForm] = useState({ companyName: "", contactName: "", email: "", phone: "", date: "", message: "" });
  const [missing, setMissing] = useState(false);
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
    if (chosen.length === 0 && !form.message.trim()) return setMissing(true);
    setMissing(false);
    const { date, message, ...who } = form;
    lead.mutate({
      ...who,
      partnershipType: "coffrets-entreprises",
      source: "entreprises",
      locale: lang,
      message: [
        ...chosen.map((p: any) => `${p.name} : ${qty[p.id]} x ${p.price} DH`),
        total > 0 ? `Estimation : ${total} DH` : "",
        date ? `Date souhaitée : ${date}` : "",
        message,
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
      <Navbar />
      <main className="flex-1">
        <section className="bg-gradient-to-br from-[#4F2631] via-[#6B3643] to-[#864654] py-16 md:py-24">
          <div className={`container grid items-center gap-12 ${offers.some((p: any) => p.image) ? "lg:grid-cols-2" : "text-center"}`}>
            <div>
              <Link href={`/${lang}/commerce-solidaire`} className="text-sm text-[#CDBB8A] underline">{text.back}</Link>
              <p className="mt-6 text-sm font-semibold uppercase tracking-widest text-[#CDBB8A]">{text.title}</p>
              <h1 className="text-5xl md:text-7xl font-bold leading-tight text-[#F2E9D3] my-4" style={caveat}>{text.heroTitle}</h1>
              <p className="text-lg text-[#E6DCC3] max-w-xl leading-relaxed mx-auto lg:mx-0">{text.hero}</p>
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
              <label className="block text-sm text-[#E6DCC3] space-y-1">
                <span>{text.message}</span>
                <Textarea className={field} value={form.message} onChange={e => setForm(prev => ({ ...prev, message: e.target.value }))} />
              </label>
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
      </main>
      <Footer />
    </div>
  );
}
