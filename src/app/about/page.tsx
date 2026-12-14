import type { Metadata } from "next";

export const metadata: Metadata = { title: "المصادر وحقوق الصور | IronPulse AI" };

export default function AboutPage() {
  return <main id="main-content" className="app-page about-page">
    <h1 className="page-heading">المصادر وحقوق الصور</h1>
    <p className="muted">نتيح لك الاطلاع على مصادر التمارين والصور والتراخيص الخاصة بها.</p>
    <section className="panel about-section" aria-labelledby="exercise-credits">
      <h2 id="exercise-credits">مكتبة التمارين</h2>
      <p>بيانات التمارين والصور من <a href="https://github.com/yuhonas/free-exercise-db" target="_blank" rel="noopener noreferrer"><bdi lang="en" dir="ltr">free-exercise-db</bdi></a>، ومتاحة للاستخدام بموجب ترخيص الملكية العامة. أُضيفت التسميات والإرشادات العربية داخل التطبيق.</p>
      <a href="/exercises/ATTRIBUTION.md">تفاصيل مصدر التمارين</a> · <a href="/exercises/LICENSE.md">نص الترخيص</a>
    </section>
    <section className="panel about-section" aria-labelledby="photo-credits">
      <h2 id="photo-credits">الصور التحريرية</h2>
      <p>صور الصالة الرياضية من <bdi lang="en" dir="ltr">Unsplash</bdi>، بموجب <a href="https://unsplash.com/license" target="_blank" rel="noopener noreferrer">ترخيص الصور</a>. لا توحي الصور بتأييد الأشخاص الظاهرين فيها للتطبيق.</p>
      <a href="/images/editorial/LICENSE.md">تفاصيل حقوق الصور</a>
    </section>
    <section className="panel about-section" aria-labelledby="anatomy-credits">
      <h2 id="anatomy-credits">رسوم العضلات</h2>
      <p>رسوم الجسم من <bdi lang="en" dir="ltr">react-body-highlighter</bdi>، حقوق النشر <bdi dir="ltr">2020 GV79</bdi>، بموجب ترخيص <bdi lang="en" dir="ltr">MIT</bdi>.</p>
      <a href="/anatomy/LICENSE.txt">نص ترخيص الرسوم</a>
    </section>
  </main>;
}
