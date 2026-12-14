import Image from "next/image";
import { ClipboardList, MessageCircle, WifiOff } from "lucide-react";
import { GoogleOAuthButton } from "@/components/auth/GoogleOAuthButton";
import "./landing.css";

const valuePoints = [
  { title: "خطة متفصلة على بياناتك", body: "بنحددلك التمارين والعدات وأوزان البداية على حسب سنك ووزنك وهدفك.", icon: ClipboardList },
  { title: "شغال معاك جوه الجيم أوفلاين", body: "سجل أوزانك وعداتك ومؤقت الراحة حتى لو مفيش شبكة في الجيم.", icon: WifiOff },
  { title: "مدرب ذكي فاهم حالتك", body: "بيراعي أي إصابة عندك ويجاوب على أسئلتك بناء على أبحاث رياضية موثوقة.", icon: MessageCircle },
];

const steps = [
  { number: "١", copy: <>سجل دخولك بحساب <bdi lang="en" dir="ltr">Google</bdi></> },
  { number: "٢", copy: "جاوب على كام سؤال سريع عن هدفك وإصاباتك" },
  { number: "٣", copy: "راجع خطتك وعدلها وابدأ تمرينك" },
];

export function LandingHero() {
  return <main id="main-content" className="marketing-page landing-page" lang="ar" dir="rtl">
    <section className="landing-hero" aria-labelledby="landing-title">
      <div className="landing-hero-copy">
        <h1 id="landing-title">قوتك بتبدأ من هنا.</h1>
        <p className="landing-subtitle">جسمك، وقتك، وخطة تمرين متفصلة على مقاسك وتراعي إصاباتك.</p>
        <div className="landing-hero-action">
          <GoogleOAuthButton />
          <p className="landing-trust">دخول سريع بحساب جوجل من غير باسورد، وبياناتك محفوظة لحسابك بس.</p>
        </div>
      </div>
      <div className="landing-hero-visual">
        <Image src="/images/editorial/lower-body.jpg" alt="رياضي بيتمرن على البار في الجيم" fill priority sizes="(max-width: 700px) 100vw, 50vw" />
      </div>
    </section>

    <section className="landing-values" aria-labelledby="values-title">
      <h2 id="values-title">تمرين أذكى، من غير تعقيد</h2>
      <div className="landing-value-grid">
        {valuePoints.map(({ title, body, icon: Icon }) => <article className="landing-value-card" key={title}>
          <Icon size={22} aria-hidden="true" />
          <h3>{title}</h3>
          <p>{body}</p>
        </article>)}
      </div>
    </section>

    <section className="landing-steps" aria-labelledby="steps-title">
      <div className="landing-section-heading"><span className="landing-section-mark" aria-hidden="true" /><h2 id="steps-title">تلات خطوات وتبدأ</h2><p>كل اللي محتاجه عشان تدخل الجيم بخطة واضحة.</p></div>
      <ol className="landing-step-list">
        {steps.map(({ number, copy }) => <li key={number}><span aria-hidden="true">{number}</span><p>{copy}</p></li>)}
      </ol>
    </section>

    <section className="landing-final-cta" aria-labelledby="final-cta-title">
      <h2 id="final-cta-title">جاهز تبدأ على مقاسك؟</h2>
      <GoogleOAuthButton />
    </section>
  </main>;
}
