"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import { ArrowUpRight, BookOpen, Check, MessageSquare, Send, WifiOff, X } from "lucide-react";
import { useApp } from "@/components/app/AppProvider";
import { db, type SavedRagAnswerRecord } from "@/lib/offline/db";
import "./coach.css";

type Citation = SavedRagAnswerRecord["citations"][number];
type DisplayAnswer = SavedRagAnswerRecord & { cached?: boolean };

function normalizeQuestion(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

function safeSource(value?: string | null): string | undefined {
  try { const url = new URL(value ?? ""); return ["https:", "http:"].includes(url.protocol) ? url.href : undefined; }
  catch { return undefined; }
}

function parseAnswer(value: unknown): { answer: string; citations: Citation[]; grounded: boolean } | null {
  if (!value || typeof value !== "object" || !("answer" in value) || typeof value.answer !== "string" || !value.answer.trim() || value.answer.length > 10000 || !("citations" in value) || !Array.isArray(value.citations) || value.citations.length > 8 || !("grounded" in value) || typeof value.grounded !== "boolean") return null;
  const citations: Citation[] = [];
  for (const item of value.citations) {
    if (!item || typeof item !== "object" || typeof item.title !== "string") return null;
    const id = typeof item.document_id === "string" ? item.document_id : typeof item.id === "string" ? item.id : null;
    if (!id) return null;
    citations.push({ id, title: item.title, source: typeof item.source === "string" ? item.source : undefined, source_url: safeSource(item.source_url) ?? null });
  }
  if (value.grounded && citations.length === 0) return null;
  return { answer: value.answer, citations, grounded: value.grounded };
}

export function RagCoachDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { userId, ready, language, t } = useApp();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const controller = useRef<AbortController | null>(null);
  const requestId = useRef(0);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(true);
  const [error, setError] = useState("");
  const [signInNeeded, setSignInNeeded] = useState(false);
  const [answer, setAnswer] = useState<DisplayAnswer | null>(null);
  const [cacheWarning, setCacheWarning] = useState("");
  const history = useLiveQuery(async () => {
    if (!ready) return [];
    try {
      const answers = await db.saved_rag_answers.filter((record) => record.owner_user_id === userId && record.language === language).sortBy("created_at");
      return answers.slice(-10);
    } catch { return []; }
  }, [ready, userId, language], []);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);

  useEffect(() => {
    requestId.current += 1;
    controller.current?.abort();
    setBusy(false);
    setAnswer(null);
    setError("");
    setCacheWarning("");
    setQuestion("");
    setSignInNeeded(false);
  }, [userId, language]);

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (!open) { if (node.open) node.close(); return; }
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    if (!node.open) node.showModal();
    document.body.style.overflow = "hidden";
    input.current?.focus({ preventScroll: true });
    return () => {
      requestId.current += 1;
      controller.current?.abort();
      setBusy(false);
      if (node.open) node.close();
      document.body.style.overflow = previousOverflow;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => {
    if (open && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [open, answer, history.length, busy]);

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !ready) return;
    const submitted = question.trim();
    if (submitted.length < 3 || submitted.length > 2000) return;
    setBusy(true);
    setError("");
    setCacheWarning("");
    setSignInNeeded(false);
    const currentRequest = ++requestId.current;
    const owner = userId;
    const requestedLanguage = language;
    let cached: SavedRagAnswerRecord | undefined;
    try {
      const matches = await db.saved_rag_answers.filter((record) => record.owner_user_id === owner && record.language === requestedLanguage && normalizeQuestion(record.question) === normalizeQuestion(submitted)).sortBy("created_at");
      cached = matches.at(-1);
    } catch { /* Live coaching remains usable when answer caching is unavailable. */ }
    if (requestId.current !== currentRequest) return;
    if (!navigator.onLine) {
      if (cached) { setAnswer({ ...cached, cached: true }); setQuestion(""); }
      else setError(t("You're offline and this question has no saved answer. Try a question from your history or reconnect.", "أنت دون اتصال ولا توجد إجابة محفوظة لهذا السؤال. جرّب سؤالاً من سجلك أو أعد الاتصال."));
      setBusy(false);
      return;
    }
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    const timeout = window.setTimeout(() => abort.abort(), 60_000);
    try {
      const response = await fetch("/api/ai/coach", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question: submitted, language: requestedLanguage }), signal: abort.signal, cache: "no-store" });
      const body: unknown = await response.json();
      if (requestId.current !== currentRequest) return;
      if (!response.ok) {
        setSignInNeeded(response.status === 401);
        if (response.status === 401) throw new Error(t("Sign in to ask your research coach. Saved answers remain available offline.", "سجّل الدخول لسؤال مدربك البحثي. الإجابات المحفوظة متاحة دون اتصال."));
        if (response.status === 429) throw new Error(t("You've reached the hourly question limit. Please try again later.", "وصلت إلى الحد المسموح للأسئلة خلال الساعة. حاول لاحقاً."));
        throw new Error(t("The research coach is temporarily unavailable. Please try again.", "المدرب البحثي غير متاح مؤقتاً. حاول مرة أخرى."));
      }
      const parsed = parseAnswer(body);
      if (!parsed) throw new Error(t("The coach returned an unreadable answer. Please try again.", "أعاد المدرب إجابة غير مقروءة. حاول مرة أخرى."));
      const record: DisplayAnswer = { id: crypto.randomUUID(), owner_user_id: owner, question: submitted, ...parsed, language: requestedLanguage, created_at: new Date().toISOString() };
      setAnswer(record);
      setQuestion("");
      try { await db.saved_rag_answers.put(record); }
      catch { if (requestId.current === currentRequest) setCacheWarning(t("This answer could not be cached on this device.", "تعذّر حفظ هذه الإجابة دون اتصال على هذا الجهاز.")); }
    } catch (cause) {
      if (requestId.current !== currentRequest) return;
      if (cached) {
        setAnswer({ ...cached, cached: true });
        setQuestion("");
        setCacheWarning(t("The live request failed. Showing your saved answer from this device.", "تعذّر الطلب المباشر. نعرض إجابتك المحفوظة على هذا الجهاز."));
      } else setError(cause instanceof Error && cause.name === "AbortError" ? t("The request timed out. Please try again.", "انتهت مهلة الطلب. حاول مرة أخرى.") : cause instanceof Error && cause.name === "Error" ? cause.message : t("The research coach could not be reached. Check your connection and try again.", "تعذّر الوصول إلى المدرب البحثي. تحقق من اتصالك وحاول مرة أخرى."));
    } finally {
      window.clearTimeout(timeout);
      if (requestId.current === currentRequest) setBusy(false);
    }
  }

  const visibleAnswer = answer?.owner_user_id === userId && answer.language === language ? answer : null;
  const messages: DisplayAnswer[] = [...history.filter((record) => record.owner_user_id === userId && record.language === language && record.id !== visibleAnswer?.id).map((record) => ({ ...record, cached: true })), ...(visibleAnswer ? [visibleAnswer] : [])].slice(-10);
  const prompts = [t("How should I progress my training?", "كيف أتقدم في تدريبي؟"), t("How much rest between sets?", "كم أستريح بين المجموعات؟"), t("What does research say about creatine?", "ماذا تقول الأبحاث عن الكرياتين؟")];

  return (
    <dialog ref={dialog} className="rag-coach-drawer" aria-labelledby="coach-title" aria-describedby="coach-description" onCancel={(event) => { event.preventDefault(); onClose(); }} onClick={(event) => {
      if (event.target !== event.currentTarget) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
    }}>
      <div className="coach-drawer-layout">
        <header className="coach-drawer-header"><div className="coach-brand-icon"><MessageSquare size={23} /></div><div><p className="eyebrow">{t("SCIENCE, IN YOUR CORNER", "العلم إلى جانبك")}</p><h2 id="coach-title">{t("The Pulse Coach", "المدرب بالس")}</h2></div><button type="button" className="button coach-close" onClick={onClose} aria-label={t("Close research coach", "أغلق المدرب البحثي")}><X size={19} /><span>{t("Close", "إغلاق")}</span></button></header>
        <p id="coach-description" className="coach-description">{t("Ask about training, recovery, or nutrition. Answers draw on our sports science library, with sources you can inspect.", "اسأل عن التدريب أو التعافي أو التغذية. تأتي الإجابات من مكتبتنا لعلوم الرياضة بمصادر يمكنك مراجعتها.")}</p>
        <div className="coach-connection"><span>{online ? <BookOpen size={15} /> : <WifiOff size={15} />}{online ? t("Research library · live when connected", "مكتبة الأبحاث · مباشرة عند الاتصال") : t("Offline · saved answers only", "دون اتصال · الإجابات المحفوظة فقط")}</span><span>{t("Private to your account", "خاص بحسابك")}</span></div>
        <p className="sr-only" role="status">{visibleAnswer ? visibleAnswer.cached ? t("Your saved answer is ready below.", "إجابتك المحفوظة جاهزة أدناه.") : t("Your research answer is ready below.", "إجابتك البحثية جاهزة أدناه.") : ""}</p>
        <div className="coach-history" ref={scroll} role="region" aria-label={t("Coaching conversation history", "سجل محادثة التدريب")} tabIndex={0}>
          {messages.length === 0 && <div className="coach-empty"><span className="coach-empty-mark">↗</span><h3>{t("A little clarity for your next rep.", "وضوح أكبر لتكرارك القادم.")}</h3><p>{t("Ask a question to get a cited answer. Your answers will be saved here for your next offline gym session.", "اسأل سؤالاً للحصول على إجابة موثّقة. تُحفظ إجاباتك هنا لجلستك القادمة دون اتصال.")}</p></div>}
          {messages.map((record) => <article className="coach-exchange" key={record.id}><div className="coach-question"><span className="coach-message-label">{t("YOU", "أنت")}</span><p>{record.question}</p></div><div className="coach-answer"><div className="coach-answer-heading"><span className="coach-message-label">{t("PULSE COACH", "المدرب بالس")}</span><span className="coach-answer-kind">{record.cached ? t("Saved answer", "إجابة محفوظة") : record.grounded === false ? t("Insufficient evidence", "أدلة غير كافية") : <><Check size={11} />{t("Cited answer", "إجابة موثّقة")}</>}</span></div><p className="coach-answer-text">{record.answer}</p>{record.citations.length > 0 && <div className="coach-citations" aria-label={t("Research citations", "المراجع البحثية")}>{record.citations.map((citation, index) => <details className="coach-citation" key={`${citation.id}:${index}`}><summary><span className="mono">[{index + 1}]</span><BookOpen size={12} /><span>{citation.title}</span></summary><div><p>{citation.source ?? citation.title}</p>{safeSource(citation.source_url) && <a href={safeSource(citation.source_url)} target="_blank" rel="noopener noreferrer">{t("Read the source", "اقرأ المصدر")}<ArrowUpRight size={14} /></a>}</div></details>)}</div>}<time className="coach-answer-date mono" dateTime={record.created_at}>{new Intl.DateTimeFormat(language === "ar" ? "ar-EG" : "en-GB", { timeZone: "Africa/Cairo", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(record.created_at))}</time></div></article>)}
          {busy && <p className="coach-thinking" role="status">{t("Searching the research library…", "جارٍ البحث في مكتبة الأبحاث…")}</p>}
        </div>
        <div className="coach-composer"><div className="coach-prompts" aria-label={t("Suggested questions", "أسئلة مقترحة")}>{prompts.map((prompt) => <button key={prompt} type="button" onClick={() => { setQuestion(prompt); input.current?.focus(); }} disabled={busy}>{prompt}</button>)}</div><form onSubmit={ask}><label className="field-label" htmlFor="coach-question">{t("Your question", "سؤالك")}</label><textarea ref={input} id="coach-question" className="field" value={question} onChange={(event) => setQuestion(event.target.value)} required minLength={3} maxLength={2000} rows={2} placeholder={t("Ask about your next step…", "اسأل عن خطوتك القادمة…")} disabled={busy} /><div className="coach-send-row"><span className="mono"><bdi dir="ltr">{question.length} / 2000</bdi></span><button type="submit" className="button button-primary" disabled={busy || !ready || question.trim().length < 3}><Send size={16} />{busy ? t("Researching…", "جارٍ البحث…") : t("Ask coach", "اسأل المدرب")}</button></div></form>{error && <p className="coach-error" role="alert">{error}{signInNeeded && <> <Link href="/login">{t("Continue with Google", "المتابعة باستخدام Google")}</Link></>}</p>}{cacheWarning && <p className="coach-cache-notice" role="status">{cacheWarning}</p>}<p className="coach-footnote">{t("Research guidance supports your decisions. It does not assess injuries or replace your clinician.", "الإرشادات البحثية تدعم قراراتك. لا تقيّم الإصابات ولا تحل محل طبيبك.")}</p></div>
      </div>
    </dialog>
  );
}
