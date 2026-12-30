import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "wouter";
import Footer from "@/components/Footer";
import { mediaUrl } from "@/lib/media";
import { COMMUNITY_URL } from "@/lib/subdomain-location";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Gift, Globe, Heart, Users } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";

const fr = {
  title: "Entreprises et Partenaires",
  desc: "Coffrets solidaires en quantité pour vos équipes, clients et partenaires.",
  cta: "Voir les offres",
  heroTitle: "Et si votre entreprise partageait bien plus qu'un simple Ftour ?",
  hero: "Offrez à vos collaborateurs, clients et partenaires un moment de convivialité autour du Ramadan, tout en contribuant à une initiative solidaire qui rassemble depuis 2015.",
  heroCta: "Organiser mon Ftour d'entreprise",
  heroCta2: "Découvrir nos coffrets",
  audiences: ["Pour vos collaborateurs", "Pour vos clients et partenaires", "Pour vos événements et actions RSE"],
  quote: "Demander un devis",
  whyTitle: "Trois raisons de choisir Ftour Bab Rayan",
  why: [
    ["Offrir une expérience mémorable", "Des coffrets préparés avec soin pour remercier vos collaborateurs, fidéliser vos clients et renforcer vos relations professionnelles."],
    ["Donner du sens à votre engagement", "Chaque commande s'inscrit dans une initiative solidaire : les bénéfices reviennent à l'association Bab Rayan, pour les actions en faveur des enfants."],
    ["Renforcer vos liens professionnels", "Faites du Ramadan une occasion de créer du lien, de valoriser vos équipes et de partager vos valeurs."],
  ],
  eventTitle: "Depuis 2015, le partage rassemble.",
  eventBody: "Derrière chaque édition de Ftour Bab Rayan, il y a des bénévoles, des partenaires et des donateurs qui offrent ensemble un moment de partage et de convivialité.",
  stats: [["31 200+", "repas servis depuis 2015"], ["2015", "année de lancement"]],
  eventLink: "Découvrir l'événement",
  galleryLink: "Voir les éditions précédentes",
  offers: "Des coffrets pour partager l'esprit du Ramadan.",
  offersBody: "Pour remercier vos collaborateurs, surprendre vos clients ou offrir une attention à vos partenaires.",
  choose: "Choisir ce coffret",
  bulk: "Commandes groupées, personnalisation et demandes spécifiques : nous vous accompagnons dans l'organisation de votre commande.",
  customQuote: "Demander un devis personnalisé",
  empty: "Les offres arrivent bientôt. Contactez-nous.",
  unit: "DH l'unité",
  how: "Commander pour votre entreprise, en toute simplicité.",
  steps: [
    ["Choisissez vos coffrets", "Selon votre entreprise et votre budget."],
    ["Envoyez votre demande", "Quantités, besoins de personnalisation et coordonnées."],
    ["Recevez votre proposition", "Notre équipe vous contacte pour confirmer les détails."],
    ["Validez votre commande", "Nous organisons ensuite sa préparation."],
  ],
  howCta: "Obtenir mon devis",
  teamTitle: "Une aventure humaine avant tout.",
  teamBody: "Organisateurs, bénévoles, partenaires et soutiens : chacun donne de son temps et de son énergie pour faire de chaque édition un moment de partage.",
  motto: "Votre entreprise offre. Vos collaborateurs partagent. Ensemble, vous faites vivre la solidarité.",
  formTitle: "Construisons ensemble votre offre entreprise.",
  formBody: "Parlez-nous de votre projet : notre équipe construit avec vous une proposition adaptée.",
  company: "Entreprise",
  contact: "Nom et prénom",
  email: "E-mail professionnel",
  phone: "Téléphone",
  date: "Date souhaitée",
  needsLabel: "Votre besoin",
  needs: ["Coffrets pour collaborateurs", "Cadeaux clients et partenaires", "Événement d'entreprise", "Commande personnalisée"],
  budget: "Budget indicatif (facultatif)",
  message: "Message complémentaire (facultatif)",
  delivery: "Récupération des coffrets",
  pickup: "Je récupère sur place",
  ship: "Je me fais livrer",
  address: "Adresse de livraison",
  qty: "Quantité",
  total: "Estimation indicative",
  send: "Recevoir mon devis personnalisé",
  sending: "Envoi…",
  needQty: "Indiquez une quantité pour au moins un coffret, ou décrivez votre besoin dans le message.",
  sent: "Merci, votre demande est enregistrée. Notre équipe vous recontactera.",
  error: "L'envoi a échoué. Écrivez-nous à contact@ftourbabrayan.ma.",
  privacy: "Vos informations servent uniquement à traiter votre demande.",
  moreTitle: "Et si votre engagement allait encore plus loin ?",
  more: [
    ["Devenir partenaire", "Associez votre entreprise à une initiative solidaire.", "Découvrir le partenariat"],
    ["Faire un don", "Soutenez directement l'organisation de l'événement.", "Contribuer"],
    ["Devenir bénévole", "Participez concrètement à l'organisation.", "Rejoindre les bénévoles"],
  ],
  ecoTitle: "Découvrez aussi notre écosystème",
  eco: ["Initiatives et produits de l'économie solidaire.", "Un espace de rencontre, de collaboration et de partage."],
  nav: ["L'événement", "Coffrets", "Commander", "L'équipe"],
};

export const ENTREPRISES_TEXT: Record<string, typeof fr> = {
  fr,
  en: {
    title: "Companies and Partners",
    desc: "Solidarity gift boxes in bulk for your teams, clients and partners.",
    cta: "See offers",
    heroTitle: "What if your company shared more than just a Ftour?",
    hero: "Give your staff, clients and partners a warm Ramadan moment, while contributing to a solidarity initiative that has brought people together since 2015.",
    heroCta: "Plan my company Ftour",
    heroCta2: "Discover our boxes",
    audiences: ["For your staff", "For your clients and partners", "For your events and CSR work"],
    quote: "Request a quote",
    whyTitle: "Three reasons to choose Ftour Bab Rayan",
    why: [
      ["A memorable experience", "Carefully prepared boxes to thank your staff, keep your clients close and strengthen business relationships."],
      ["A meaningful commitment", "Every order is part of a solidarity initiative: profits go to the Bab Rayan association, for its work with children."],
      ["Stronger professional ties", "Make Ramadan a time to connect, recognise your teams and share your values."],
    ],
    eventTitle: "Sharing has brought people together since 2015.",
    eventBody: "Behind every edition of Ftour Bab Rayan are volunteers, partners and donors who create a moment of sharing together.",
    stats: [["31,200+", "meals served since 2015"], ["2015", "year it started"]],
    eventLink: "Discover the event",
    galleryLink: "See previous editions",
    offers: "Boxes to share the spirit of Ramadan.",
    offersBody: "To thank your staff, surprise your clients or show your partners you care.",
    choose: "Choose this box",
    bulk: "Bulk orders, customisation and special requests: we help you organise your order.",
    customQuote: "Request a tailored quote",
    empty: "Offers coming soon. Contact us.",
    unit: "DH each",
    how: "Ordering for your company, made simple.",
    steps: [
      ["Choose your boxes", "To suit your company and budget."],
      ["Send your request", "Quantities, customisation needs and contact details."],
      ["Receive your proposal", "Our team contacts you to confirm the details."],
      ["Confirm your order", "We then organise its preparation."],
    ],
    howCta: "Get my quote",
    teamTitle: "A human adventure first.",
    teamBody: "Organisers, volunteers, partners and supporters: each gives time and energy to make every edition a moment of sharing.",
    motto: "Your company gives. Your staff share. Together, you keep solidarity alive.",
    formTitle: "Let's build your company offer together.",
    formBody: "Tell us about your project: our team builds a suitable proposal with you.",
    company: "Company",
    contact: "Full name",
    email: "Work email",
    phone: "Phone",
    date: "Preferred date",
    needsLabel: "Your need",
    needs: ["Boxes for staff", "Client and partner gifts", "Company event", "Custom order"],
    budget: "Indicative budget (optional)",
    message: "Additional message (optional)",
    delivery: "Getting your boxes",
    pickup: "I will pick them up",
    ship: "Deliver them to me",
    address: "Delivery address",
    qty: "Quantity",
    total: "Indicative estimate",
    send: "Get my tailored quote",
    sending: "Sending…",
    needQty: "Enter a quantity for at least one box, or describe your need in the message.",
    sent: "Thank you, your request is saved. Our team will get back to you.",
    error: "Sending failed. Email us at contact@ftourbabrayan.ma.",
    privacy: "Your details are used only to handle your request.",
    moreTitle: "What if your commitment went further?",
    more: [
      ["Become a partner", "Join your company to a solidarity initiative.", "Discover partnership"],
      ["Donate", "Directly support the organisation of the event.", "Contribute"],
      ["Volunteer", "Take part in running the event.", "Join the volunteers"],
    ],
    ecoTitle: "Explore our ecosystem too",
    eco: ["Initiatives and products of the solidarity economy.", "A space to meet, collaborate and share."],
    nav: ["The event", "Boxes", "Ordering", "The team"],
  },
  ar: {
    title: "الشركات والشركاء",
    desc: "علب تضامنية بالجملة لفرقكم وزبنائكم وشركائكم.",
    cta: "اطلعوا على العروض",
    heroTitle: "ماذا لو تقاسمت شركتكم أكثر من مجرد فطور؟",
    hero: "قدموا لموظفيكم وزبنائكم وشركائكم لحظة دافئة في رمضان، وساهموا في مبادرة تضامنية تجمع الناس منذ 2015.",
    heroCta: "أنظم فطور شركتي",
    heroCta2: "اكتشفوا علبنا",
    audiences: ["لموظفيكم", "لزبنائكم وشركائكم", "لمناسباتكم ومبادرات المسؤولية الاجتماعية"],
    quote: "اطلبوا عرض أثمان",
    whyTitle: "ثلاثة أسباب لاختيار فطور باب ريان",
    why: [
      ["تجربة لا تنسى", "علب محضرة بعناية لشكر موظفيكم والحفاظ على زبنائكم وتقوية علاقاتكم المهنية."],
      ["التزام له معنى", "كل طلب جزء من مبادرة تضامنية: تعود الأرباح إلى جمعية باب ريان لفائدة الأطفال."],
      ["روابط مهنية أقوى", "اجعلوا من رمضان فرصة للتواصل وتقدير فرقكم وتقاسم قيمكم."],
    ],
    eventTitle: "منذ 2015، المشاركة تجمعنا.",
    eventBody: "وراء كل دورة من فطور باب ريان متطوعون وشركاء ومتبرعون يصنعون معاً لحظة تقاسم.",
    stats: [["31,200+", "وجبة قدمت منذ 2015"], ["2015", "سنة الانطلاق"]],
    eventLink: "اكتشفوا الحدث",
    galleryLink: "شاهدوا الدورات السابقة",
    offers: "علب لتقاسم روح رمضان.",
    offersBody: "لشكر موظفيكم أو مفاجأة زبنائكم أو تقدير شركائكم.",
    choose: "اختاروا هذه العلبة",
    bulk: "طلبات بالجملة وتخصيص وطلبات خاصة: نرافقكم في تنظيم طلبكم.",
    customQuote: "اطلبوا عرضاً مخصصاً",
    empty: "العروض قريباً. اتصلوا بنا.",
    unit: "درهم للوحدة",
    how: "الطلب لشركتكم بكل بساطة.",
    steps: [
      ["اختاروا علبكم", "حسب شركتكم وميزانيتكم."],
      ["أرسلوا طلبكم", "الكميات وحاجيات التخصيص ومعلومات الاتصال."],
      ["توصلوا بالعرض", "يتصل بكم فريقنا لتأكيد التفاصيل."],
      ["أكدوا الطلب", "ثم ننظم تحضيره."],
    ],
    howCta: "أحصل على عرضي",
    teamTitle: "مغامرة إنسانية قبل كل شيء.",
    teamBody: "منظمون ومتطوعون وشركاء وداعمون: كل واحد يمنح وقته وطاقته لتكون كل دورة لحظة تقاسم.",
    motto: "شركتكم تهدي. موظفوكم يتقاسمون. ومعاً تبقون التضامن حياً.",
    formTitle: "لنبن معاً عرض شركتكم.",
    formBody: "حدثونا عن مشروعكم: يعد فريقنا معكم عرضاً مناسباً.",
    company: "الشركة",
    contact: "الاسم الكامل",
    email: "البريد الإلكتروني المهني",
    phone: "الهاتف",
    date: "التاريخ المطلوب",
    needsLabel: "حاجتكم",
    needs: ["علب للموظفين", "هدايا للزبناء والشركاء", "مناسبة للشركة", "طلب مخصص"],
    budget: "الميزانية التقديرية (اختياري)",
    message: "رسالة إضافية (اختياري)",
    delivery: "استلام العلب",
    pickup: "أستلمها بنفسي",
    ship: "أريد التوصيل",
    address: "عنوان التوصيل",
    qty: "الكمية",
    total: "تقدير أولي",
    send: "أحصل على عرضي المخصص",
    sending: "جار الإرسال…",
    needQty: "حددوا كمية لعلبة واحدة على الأقل أو صفوا حاجتكم في الرسالة.",
    sent: "شكراً، تم تسجيل طلبكم. سيتصل بكم فريقنا.",
    error: "تعذر الإرسال. راسلونا على contact@ftourbabrayan.ma.",
    privacy: "تستعمل معلوماتكم لمعالجة طلبكم فقط.",
    moreTitle: "ماذا لو ذهب التزامكم أبعد؟",
    more: [
      ["كونوا شركاء", "اربطوا شركتكم بمبادرة تضامنية.", "اكتشفوا الشراكة"],
      ["تبرعوا", "ادعموا تنظيم الحدث مباشرة.", "ساهموا"],
      ["تطوعوا", "شاركوا في التنظيم.", "انضموا إلى المتطوعين"],
    ],
    ecoTitle: "اكتشفوا أيضاً منظومتنا",
    eco: ["مبادرات ومنتجات الاقتصاد التضامني.", "فضاء للقاء والتعاون والتقاسم."],
    nav: ["الحدث", "العلب", "الطلب", "الفريق"],
  },
};

const card = "bg-[#6B3643] rounded-2xl border border-[#F2E9D3]/10";
const field = "bg-transparent border-[#F2E9D3]/30 text-[#F2E9D3]";
const heading = "text-3xl md:text-4xl font-bold mb-4 text-center";
const solid = "rounded-full px-8 bg-[#CDBB8A] text-[#4F2631] hover:bg-[#F2E9D3]";
const outline = "rounded-full px-8 border-[#CDBB8A] bg-transparent text-[#CDBB8A] hover:bg-[#CDBB8A] hover:text-[#4F2631]";
const caveat = { fontFamily: "Caveat, cursive" };
const FALLBACK_PHOTO = "Images siteweb/WhatsApp Image 2026-02-16 at 10.17.55.jpeg";

// GA4 events; no-op when gtag is not loaded.
const track = (event: string, params: Record<string, unknown> = {}) =>
  (window as Window & { gtag?: (...args: unknown[]) => void }).gtag?.("event", event, params);

export default function Entreprises() {
  const { t, dir, lang, setLang, languages } = useI18n();
  const text = ENTREPRISES_TEXT[lang] ?? fr;
  // Offers = active pastry products in category "Coffret", managed from the admin catalogue.
  const { data, isLoading } = trpc.catalogProducts.listPublic.useQuery({ productType: "patisserie" });
  const offers = (data ?? []).filter((p: any) => p.category?.trim().toLowerCase() === "coffret");
  // Real event photos (published gallery) and team members of the latest edition.
  const gallery = trpc.public.galleryPhotos.useQuery({ sort: "featured", pageSize: 12 }, { staleTime: 5 * 60_000 });
  const items: any[] = (gallery.data?.items ?? []).filter((p: any) => p.image_medium_url || p.image_thumb_url || p.image_original_url);
  const hero = items[0] && (items[0].image_medium_url || items[0].image_original_url || items[0].image_thumb_url);
  // Thumbnails first for the grid: originals are heavy on mobile.
  const photos: string[] = items.slice(1, 7).map(p => p.image_medium_url || p.image_thumb_url || p.image_original_url);
  const team = trpc.team.listPublic.useQuery({});
  const latest = Math.max(0, ...(team.data ?? []).map((m: any) => m.edition));
  const members = (team.data ?? []).filter((m: any) => m.edition === latest && m.photoUrl).slice(0, 6);

  const [qty, setQty] = useState<Record<number, number>>({});
  const [form, setForm] = useState({ companyName: "", contactName: "", email: "", phone: "", date: "", address: "", budget: "", message: "" });
  const [needs, setNeeds] = useState<number[]>([]);
  const [missing, setMissing] = useState(false);
  const [ship, setShip] = useState(false);
  const started = useRef(false);
  const lead = trpc.partnerLeads.create.useMutation({ onSuccess: () => track("generate_lead", { source: "entreprises" }) });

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

  const cta = (label: string, href: string, id: string, className = solid) => (
    <Button asChild size="lg" variant={className === outline ? "outline" : "default"} className={`${className} h-auto min-h-11 whitespace-normal text-center`}>
      <a href={href} onClick={() => track("cta_click", { label: id })}>{label}</a>
    </Button>
  );

  const chosen = offers.filter((p: any) => qty[p.id] > 0);
  const total = chosen.reduce((sum: number, p: any) => sum + Number(p.price) * qty[p.id], 0);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    // A custom request may come without quantities if it says what is needed.
    if (offers.length > 0 && chosen.length === 0 && !form.message.trim()) return setMissing(true);
    setMissing(false);
    const { date, address, budget, message, ...who } = form;
    lead.mutate({
      ...who,
      partnershipType: "coffrets-entreprises",
      budgetRange: budget.trim() || undefined,
      source: "entreprises",
      locale: lang,
      message: [
        ...chosen.map((p: any) => `${p.name} : ${qty[p.id]} x ${p.price} DH`),
        total > 0 ? `Estimation : ${total} DH` : "",
        needs.length ? `Besoin : ${needs.map(i => fr.needs[i]).join(", ")}` : "",
        date ? `Date souhaitée : ${date}` : "",
        ship ? `Livraison : ${address.trim()}` : "Retrait sur place",
        message.trim(),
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
      {/* Landing page: no site menu, only anchors to the funnel steps. */}
      <header className="sticky top-0 z-50 bg-[#6B3643] border-b border-[#F2E9D3]/20">
        <div className="container flex h-16 items-center justify-between gap-3">
          <Link href={`/${lang}`} className="text-lg font-bold text-[#F2E9D3]" style={caveat}>{t.home.heroTitle}</Link>
          <nav className="hidden lg:flex gap-6 text-sm text-[#F2E9D3]">
            {["evenement", "coffrets", "commander", "equipe"].map((id, i) => (
              <a key={id} href={`#${id}`} className="hover:text-[#CDBB8A]">{text.nav[i]}</a>
            ))}
          </nav>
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
              <a href="#devis" onClick={() => track("cta_click", { label: "header" })}>{text.quote}</a>
            </Button>
          </div>
        </div>
      </header>

      <main className="flex-1">
        <section className="relative overflow-hidden bg-gradient-to-br from-[#4F2631] via-[#6B3643] to-[#864654] py-20 md:py-28 text-center">
          {hero && <img src={hero} alt="" className="absolute inset-0 h-full w-full object-cover" />}
          {hero && <div className="absolute inset-0 bg-[#4F2631]/75" />}
          <div className="container relative">
            <p className="text-sm font-semibold uppercase tracking-widest text-[#CDBB8A]">{text.title}</p>
            <h1 className="mx-auto max-w-4xl text-4xl md:text-6xl font-bold leading-tight text-[#F2E9D3] my-4" style={caveat}>{text.heroTitle}</h1>
            <p className="mx-auto max-w-2xl text-lg leading-relaxed text-[#E6DCC3]">{text.hero}</p>
            <div className="mt-8 flex flex-wrap justify-center gap-3">
              {cta(text.heroCta, "#devis", "hero")}
              {cta(text.heroCta2, "#coffrets", "hero_coffrets", outline)}
            </div>
            <ul className="mt-8 flex flex-wrap justify-center gap-x-6 gap-y-2 text-sm text-[#E6DCC3]">
              {text.audiences.map(a => <li key={a}>✓ {a}</li>)}
            </ul>
          </div>
        </section>

        <section className="bg-[#4F2631] py-16 text-center">
          <div className="container">
            <h2 className={`${heading} text-[#F2E9D3]`} style={caveat}>{text.whyTitle}</h2>
            <div className="mt-8 grid gap-8 md:grid-cols-3">
              {text.why.map(([title, body], i) => {
                const Icon = [Gift, Heart, Users][i];
                return (
                  <div key={title}>
                    <Icon className="mx-auto mb-3 h-8 w-8 text-[#CDBB8A]" aria-hidden="true" />
                    <h3 className="font-bold text-[#F2E9D3]">{title}</h3>
                    <p className="mt-2 text-sm text-[#E6DCC3]">{body}</p>
                  </div>
                );
              })}
            </div>
            <div className="mt-10">{cta(text.heroCta2, "#coffrets", "raisons")}</div>
          </div>
        </section>

        <section id="evenement" className="scroll-mt-16 py-16 md:py-20 text-center">
          <div className="container">
            <h2 className={`${heading} text-[#F2E9D3]`} style={caveat}>{text.eventTitle}</h2>
            <p className="mx-auto max-w-2xl leading-relaxed text-[#E6DCC3]">{text.eventBody}</p>
            <dl className="my-10 flex flex-wrap justify-center gap-12">
              {text.stats.map(([value, label]) => (
                <div key={label} className="flex flex-col-reverse">
                  <dt className="text-sm text-[#E6DCC3]">{label}</dt>
                  <dd className="text-5xl font-bold text-[#CDBB8A]">{value}</dd>
                </div>
              ))}
            </dl>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
              {photos.map(src => (
                <img key={src} src={src} alt="Ftour Bab Rayan" loading="lazy" className="aspect-[4/3] w-full rounded-2xl object-cover" />
              ))}
            </div>
            {!gallery.isLoading && photos.length === 0 && (
              <img src={mediaUrl(FALLBACK_PHOTO)} alt="Ftour Bab Rayan" loading="lazy" className="mx-auto aspect-[4/3] w-full max-w-xl rounded-2xl object-cover" />
            )}
            <div className="mt-6 flex flex-wrap justify-center gap-6 text-sm text-[#CDBB8A] underline">
              <Link href={`/${lang}/evenement`}>{text.eventLink}</Link>
              <Link href={`/${lang}/galerie`}>{text.galleryLink}</Link>
            </div>
            <div className="mt-8">{cta(text.quote, "#devis", "evenement")}</div>
          </div>
        </section>

        <section id="coffrets" className="bg-[#F7F1E3] py-20 text-[#4F2631] scroll-mt-16 text-center">
          <div className="container">
            <h2 className={heading} style={caveat}>{text.offers}</h2>
            <p className="mb-10">{text.offersBody}</p>
            {!isLoading && offers.length === 0 && <p>{text.empty}</p>}
            <div className="grid gap-8 md:grid-cols-3 text-start">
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
                    <p className="text-2xl font-bold">{p.price} <span className="text-sm font-medium">{text.unit}</span></p>
                    <Button asChild className="rounded-full bg-[#864654] text-[#F2E9D3] hover:bg-[#6B3643]">
                      <a href="#devis" onClick={() => { setCount(p.id, qty[p.id] || 1); track("select_item", { item_name: p.name }); }}>{text.choose}</a>
                    </Button>
                  </div>
                </article>
              ))}
            </div>
            <p className="mx-auto mt-10 mb-6 max-w-2xl italic">{text.bulk}</p>
            {cta(text.customQuote, "#devis", "coffrets", "rounded-full px-8 bg-[#864654] text-[#F2E9D3] hover:bg-[#6B3643]")}
          </div>
        </section>

        <section id="commander" className="scroll-mt-16 py-16 bg-[#6B3643] text-center">
          <div className="container">
            <h2 className={`${heading} text-[#F2E9D3]`} style={caveat}>{text.how}</h2>
            <ol className="my-10 grid gap-8 md:grid-cols-4">
              {text.steps.map(([title, body], i) => (
                <li key={title} className="text-[#E6DCC3]">
                  <span className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[#CDBB8A] text-2xl font-bold text-[#4F2631]">{i + 1}</span>
                  <h3 className="font-bold text-[#F2E9D3]">{title}</h3>
                  <p className="mt-1 text-sm">{body}</p>
                </li>
              ))}
            </ol>
            {cta(text.howCta, "#devis", "commander")}
          </div>
        </section>

        <section id="equipe" className="container scroll-mt-16 pt-16 text-center">
          <h2 className={`${heading} text-[#F2E9D3]`} style={caveat}>{text.teamTitle}</h2>
          <p className="mx-auto max-w-2xl text-[#E6DCC3]">{text.teamBody}</p>
          {members.length > 0 && (
            <ul className="mt-8 flex flex-wrap justify-center gap-8">
              {members.map((m: any) => (
                <li key={m.id} className="w-32">
                  <img src={m.photoUrl} alt="" loading="lazy" className="mx-auto h-24 w-24 rounded-full object-cover" />
                  <p className="mt-2 text-sm font-bold text-[#F2E9D3]">{m.firstName} {m.lastName}</p>
                  {m.role && <p className="text-xs text-[#CDBB8A]">{m.role}</p>}
                </li>
              ))}
            </ul>
          )}
          <Link href={`/${lang}/equipe-ftour`} className="mt-6 inline-block text-sm text-[#CDBB8A] underline">{t.nav.team}</Link>
        </section>

        <section id="devis" className="container py-20 max-w-2xl scroll-mt-16 text-center">
          <p className="mb-6 text-lg font-semibold text-[#CDBB8A]">{text.motto}</p>
          <h2 className={`${heading} text-[#F2E9D3]`} style={caveat}>{text.formTitle}</h2>
          <p className="mb-8 text-[#E6DCC3]">{text.formBody}</p>
          {lead.isSuccess ? (
            <p role="status" className={`${card} p-8 text-[#F2E9D3]`}>{text.sent}</p>
          ) : (
            <form
              onSubmit={submit}
              onFocus={() => { if (!started.current) { started.current = true; track("form_start", { form: "entreprises" }); } }}
              className={`${card} p-6 md:p-8 space-y-4 text-start`}
            >
              {offers.map((p: any) => (
                <div key={p.id} className="flex items-center justify-between gap-4 text-[#F2E9D3]">
                  <span>{p.name}</span>
                  {stepper(p)}
                </div>
              ))}
              {total > 0 && <p className="text-[#CDBB8A] font-bold">{text.total} : {total} DH</p>}
              <div className="grid gap-4 md:grid-cols-2">
                {input("contactName", text.contact, { required: true, minLength: 2, autoComplete: "name" })}
                {input("companyName", text.company, { required: true, minLength: 2, autoComplete: "organization" })}
                {input("email", text.email, { required: true, type: "email", autoComplete: "email" })}
                {input("phone", text.phone, { required: true, minLength: 8, type: "tel", autoComplete: "tel" })}
                {input("date", text.date, { type: "date" })}
                {input("budget", text.budget, { maxLength: 100 })}
              </div>
              <fieldset className="space-y-2 text-sm text-[#E6DCC3]">
                <legend className="mb-2">{text.needsLabel}</legend>
                {text.needs.map((need, i) => (
                  <label key={need} className="flex items-center gap-2">
                    <input type="checkbox" className="accent-[#CDBB8A]" checked={needs.includes(i)} onChange={e => setNeeds(prev => e.target.checked ? [...prev, i] : prev.filter(n => n !== i))} />
                    {need}
                  </label>
                ))}
              </fieldset>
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
              <label className="block text-sm text-[#E6DCC3] space-y-1">
                <span>{text.message}</span>
                <Textarea className={field} maxLength={2000} value={form.message} onChange={e => setForm(prev => ({ ...prev, message: e.target.value }))} />
              </label>
              {missing && <p role="alert" className="text-[#F2E9D3]">{text.needQty}</p>}
              {lead.isError && <p role="alert" className="text-[#F2E9D3]">{text.error}</p>}
              <Button type="submit" disabled={lead.isPending} className="w-full bg-[#CDBB8A] text-[#6B3643] hover:bg-[#F2E9D3]">
                {lead.isPending ? text.sending : text.send}
              </Button>
              <p className="text-center text-xs text-[#E6DCC3]">{text.privacy}</p>
            </form>
          )}
          <p className="mt-6 text-[#CDBB8A]">
            <a className="underline" href="mailto:contact@ftourbabrayan.ma">contact@ftourbabrayan.ma</a>
            {" · "}
            <a className="underline" href="tel:+212666690534" dir="ltr">{t.topMenu.phone}</a>
          </p>
        </section>

        <section className="bg-[#4F2631] py-16 text-center">
          <div className="container">
            <h2 className={`${heading} text-[#F2E9D3]`} style={caveat}>{text.moreTitle}</h2>
            <div className="mt-8 grid gap-6 md:grid-cols-3">
              {["devenir-partenaire", "dons", "benevole"].map((path, i) => (
                <div key={path} className={`${card} flex flex-col items-center gap-3 p-6`}>
                  <h3 className="font-bold text-[#F2E9D3]">{text.more[i][0]}</h3>
                  <p className="flex-1 text-sm text-[#E6DCC3]">{text.more[i][1]}</p>
                  <Link href={`/${lang}/${path}`} className="text-sm text-[#CDBB8A] underline">{text.more[i][2]}</Link>
                </div>
              ))}
            </div>
            <h3 className="mt-12 font-bold text-[#F2E9D3]">{text.ecoTitle}</h3>
            <div className="mt-4 grid gap-6 md:grid-cols-2 text-sm text-[#E6DCC3]">
              <p><Link href={`/${lang}/commerce-solidaire`} className="font-bold text-[#CDBB8A] underline">{t.nav.commerceSolidaire}</Link><br />{text.eco[0]}</p>
              <p><a href={COMMUNITY_URL} className="font-bold text-[#CDBB8A] underline">Community Space</a><br />{text.eco[1]}</p>
            </div>
          </div>
        </section>
      </main>

      <a href="#devis" onClick={() => track("cta_click", { label: "mobile_float" })} className="sm:hidden fixed bottom-5 left-1/2 z-40 -translate-x-1/2 whitespace-nowrap rounded-full bg-[#CDBB8A] px-5 py-3 text-sm font-bold text-[#4F2631] shadow-xl">
        {text.quote}
      </a>
      <Footer />
    </div>
  );
}
