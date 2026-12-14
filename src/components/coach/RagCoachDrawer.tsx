"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import { ArrowUpRight, BookOpen, Check, MessageSquare, Plus, Send, WifiOff, X } from "lucide-react";
import { useApp } from "@/components/app/AppProvider";
import { db, type CoachMessageRecord } from "@/lib/offline/db";
import {
  clearCoachHistory, coachAnswer, coachHistory, recentHistory, recordExchange, syncCoachHistory,
} from "@/lib/offline/coach-history";
import "./coach.css";

type DrawerProps = { open: boolean; onClose: () => void };

function safeSource(value?: string | null): string | undefined {
  try {
    const url = new URL(value ?? "");
    return ["https:", "http:"].includes(url.protocol) ? url.href : undefined;
  } catch { return undefined; }
}

function CoachMessage({ message }: { message: CoachMessageRecord }) {
  const { language, t } = useApp();
  if (message.role === "user") return (
    <div className="coach-question">
      <span className="coach-message-label">{t("YOU", "إنت")}</span>
      <p dir="auto">{message.content}</p>
    </div>
  );
  return (
    <article className="coach-exchange coach-answer">
      <div className="coach-answer-heading">
        <span className="coach-message-label">{t("PULSE COACH", "كابتن بالس")}</span>
        <span className="coach-answer-kind">{message.citations.length
          ? <><Check size={13} />{t("Cited answer", "رد بالمصادر")}</>
          : t("Insufficient research", "الأبحاث مش كفاية")}</span>
      </div>
      <p className="coach-answer-text" dir="auto">{message.content.normalize("NFC").replace(/[\u064B-\u065F\u0670]/gu, "")}</p>
      {message.citations.length > 0 && (
        <div className="coach-citations" aria-label={t("Research citations", "مصادر الرد")}>
          {message.citations.map((citation, index) => {
            const url = safeSource(citation.source_url);
            return (
              <details className="coach-citation" key={citation.id}>
                <summary><span className="mono">[{index + 1}]</span><BookOpen size={14} /><bdi>{citation.title}</bdi></summary>
                <div>
                  <p dir="auto">{citation.source ?? citation.title}</p>
                  {url && <a href={url} target="_blank" rel="noopener noreferrer">{t("Read the source", "شوف المصدر")}<ArrowUpRight size={14} /></a>}
                </div>
              </details>
            );
          })}
        </div>
      )}
      <time className="coach-answer-date mono" dateTime={message.created_at}>
        {new Intl.DateTimeFormat(language === "ar" ? "ar-EG" : "en-GB", {
          timeZone: "Africa/Cairo", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
        }).format(new Date(message.created_at))}
      </time>
    </article>
  );
}

export function RagCoachDrawer(props: DrawerProps) {
  const { userId, ready } = useApp();
  // A change of account unmounts pending requests, drafts and live subscriptions together.
  return ready && userId ? <UserChat key={userId} owner={userId} {...props} /> : null;
}

function UserChat({ open, onClose, owner }: DrawerProps & { owner: string }) {
  const { language, t } = useApp();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const controller = useRef<AbortController | null>(null);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(true);
  const [error, setError] = useState("");
  const [signInNeeded, setSignInNeeded] = useState(false);
  const [syncFailed, setSyncFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [unsaved, setUnsaved] = useState<CoachMessageRecord[]>([]);
  const [confirmClear, setConfirmClear] = useState(false);
  const history = useLiveQuery(async () => {
    if (!open) return [];
    try { return await coachHistory(owner); }
    catch { return []; }
  }, [open, owner], []);
  const messages = [...history, ...unsaved];

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);

  useEffect(() => {
    if (!online) { setRefreshing(false); return; }
    let active = true;
    setRefreshing(open);
    // A closed drawer only flushes pending local changes. It never prefetches chat.
    void syncCoachHistory(owner, open)
      .then(() => { if (active) setSyncFailed(false); })
      .catch(() => { if (active) setSyncFailed(true); })
      .finally(() => { if (active) setRefreshing(false); });
    return () => { active = false; };
  }, [open, online, owner]);

  useEffect(() => {
    const node = dialog.current;
    if (!node || !open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    if (!node.open) node.showModal();
    document.body.style.overflow = "hidden";
    input.current?.focus({ preventScroll: true });
    return () => {
      controller.current?.abort();
      controller.current = null;
      setBusy(false);
      setConfirmClear(false);
      if (node.open) node.close();
      document.body.style.overflow = previousOverflow;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => {
    if (open && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [open, messages.length, busy]);

  function upload() {
    void syncCoachHistory(owner).then(() => setSyncFailed(false)).catch(() => setSyncFailed(true));
  }

  async function newChat() {
    setBusy(true);
    setError("");
    try {
      await clearCoachHistory(owner);
      setUnsaved([]);
      setQuestion("");
      setSignInNeeded(false);
      upload();
    } catch {
      setError(t("Could not clear this conversation. Try again.", "معرفتش أمسح المحادثة. جرب تاني."));
    } finally {
      setConfirmClear(false);
      setBusy(false);
    }
  }

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitted = question.trim();
    if (busy || refreshing || !navigator.onLine || submitted.length < 3 || submitted.length > 2000) return;
    setBusy(true);
    setError("");
    setSignInNeeded(false);
    const abort = new AbortController();
    controller.current = abort;
    const timeout = window.setTimeout(() => abort.abort(), 90_000);
    try {
      const response = await fetch("/api/ai/coach", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: submitted, language, history: recentHistory(messages, owner) }),
        signal: abort.signal, cache: "no-store",
      });
      if (controller.current !== abort) return;
      if (!response.ok) {
        setSignInNeeded(response.status === 401);
        setError(response.status === 401 ? t("Sign in to continue.", "سجل دخولك عشان نكمل.")
          : response.status === 429 ? t("You've reached the hourly limit. Try again later.", "وصلت لآخر سؤال متاح ليك في الساعة دي. جرب كمان شوية.")
          : t("The coach is unavailable. Please try again.", "الكابتن مش متاح دلوقتي. جرب كمان شوية."));
        return;
      }
      const parsed = coachAnswer.safeParse(await response.json());
      if (controller.current !== abort) return;
      if (!parsed.success) {
        setError(t("The answer was incomplete. Please try again.", "الرد موصلش كامل. جرب تاني."));
        return;
      }
      const exchange = recordExchange(owner, submitted, parsed.data);
      setQuestion("");
      try {
        await db.transaction("rw", db.coach_messages, () => db.coach_messages.bulkPut(exchange));
        upload();
      } catch {
        setUnsaved(current => [...current, ...exchange]);
      }
    } catch {
      if (controller.current === abort) setError(abort.signal.aborted
        ? t("The request timed out. Try again.", "الرد اتأخر. جرب تاني.")
        : t("Check your connection and try again.", "اتأكد من النت وجرب تاني."));
    } finally {
      window.clearTimeout(timeout);
      if (controller.current === abort) { controller.current = null; setBusy(false); }
    }
  }

  const prompts = [
    t("How can I progress with my plan?", "أطور مستوايا إزاي مع خطتي؟"),
    t("How long should I rest between sets?", "أرتاح قد إيه بين المجموعات؟"),
    t("How much protein do I need?", "محتاج بروتين قد إيه؟"),
  ];
  return (
    <dialog ref={dialog} className="rag-coach-drawer" aria-labelledby="coach-title" aria-describedby="coach-description"
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
      }}>
      <div className="coach-drawer-layout">
        <div className="coach-drawer-header">
          <div className="coach-brand-icon"><MessageSquare size={23} /></div>
          <div><p className="eyebrow">{t("YOUR AI COACH", "مدربك بالذكاء الاصطناعي")}</p><h2 id="coach-title">{t("Pulse Coach", "كابتن بالس")}</h2></div>
          <button type="button" className="button coach-close" onClick={onClose} aria-label={t("Close coach", "اقفل المحادثة")}>
            <X size={19} /><span>{t("Close", "اقفل")}</span>
          </button>
        </div>
        <p id="coach-description" className="coach-description">
          {t("I use your profile, plan and recent workouts to help with training, recovery and nutrition.", "براعي بياناتك وخطتك وآخر تمارينك وانا بجاوبك عن التمرين والراحة والأكل.")}
        </p>
        <div className="coach-connection">
          {confirmClear ? <>
            <span>{t("Clear this chat from your account?", "تمسح المحادثة دي من حسابك؟")}</span>
            <button type="button" className="coach-reset" disabled={busy} onClick={newChat}>{t("Clear and start", "امسح وابدأ")}</button>
            <button type="button" className="coach-reset" disabled={busy} onClick={() => setConfirmClear(false)}>{t("Cancel", "إلغاء")}</button>
          </> : <>
            <span>{online ? <BookOpen size={15} /> : <WifiOff size={15} />}
              {online ? t("Research-backed answers", "إجابات من الأبحاث") : t("Offline · saved messages", "مفيش نت دلوقتي. دي رسايلك المحفوظة")}</span>
            <button type="button" className="coach-reset" onClick={() => setConfirmClear(true)} disabled={busy || refreshing || !messages.length}>
              <Plus size={16} />{t("New chat", "محادثة جديدة")}
            </button>
          </>}
        </div>
        <div className="coach-history" ref={scroll} role="log" aria-label={t("Coaching conversation", "محادثتك مع الكابتن")} tabIndex={0}>
          {!messages.length && !busy && (refreshing
            ? <p role="status">{t("Loading your conversation…", "بجيب رسايلك…")}</p>
            : <div className="coach-empty">
                <span className="coach-empty-mark"><MessageSquare size={30} /></span>
                <h3>{t("What’s on your mind?", "حابب تسأل عن إيه؟")}</h3>
                <p>{t("Your chat stays here so you can read it offline.", "هتلاقي رسايلك هنا حتى لو مفيش نت.")}</p>
              </div>)}
          {messages.map(message => <CoachMessage message={message} key={message.id} />)}
          {busy && !confirmClear && <p className="coach-thinking" role="status">{t("Checking the research…", "بدور في الأبحاث…")}</p>}
        </div>
        <div className="coach-composer">
          {online && !messages.length && <div className="coach-prompts" aria-label={t("Suggested questions", "أسئلة ممكن تبدأ بيها")}>
            {prompts.map(prompt => <button key={prompt} type="button" onClick={() => { setQuestion(prompt); input.current?.focus(); }} disabled={busy}>{prompt}</button>)}
          </div>}
          <form onSubmit={ask}>
            <label className="field-label" htmlFor="coach-question">{t("Your question", "سؤالك")}</label>
            <textarea ref={input} id="coach-question" className="field" value={question} onChange={event => setQuestion(event.target.value)}
              required minLength={3} maxLength={2000} rows={2} placeholder={t("Ask about your training…", "اسأل عن تمرينك…")} disabled={busy || confirmClear} />
            <div className="coach-send-row">
              <button type="submit" className="button button-primary" disabled={busy || confirmClear || refreshing || !online || question.trim().length < 3}>
                <Send size={16} />{t("Ask coach", "اسأل الكابتن")}
              </button>
            </div>
          </form>
          {error && <p className="coach-error" role="alert">{error}{signInNeeded && <> <Link href="/login">{t("Sign in with Google", "ادخل بحساب Google")}</Link></>}</p>}
          {unsaved.length > 0 ? <p className="coach-cache-notice" role="status">{t("The latest replies could not be saved.", "معرفتش أحفظ آخر الردود.")}</p>
            : online && syncFailed && <p className="coach-cache-notice" role="status">{t("Sync unavailable. Using messages on this device.", "المزامنة وقفت مؤقتا. الرسايل اللي شايفها محفوظة على الجهاز ده.")}</p>}
          <p className="coach-footnote">{t("See a clinician about pain or injuries.", "لو عندك وجع أو إصابة، راجع دكتور قبل ما تكمل التمرين.")}</p>
        </div>
      </div>
    </dialog>
  );
}
