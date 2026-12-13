"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Pause, Play, Plus, RotateCcw, Timer, X } from "lucide-react";
import { useApp } from "@/components/app/AppProvider";
import { cn } from "@/lib/utils";

interface TimerState {
  duration: number;
  total: number;
  remaining: number;
  deadline: number;
  running: boolean;
  started: boolean;
}

export interface RestTimerHandle {
  start: (seconds: number) => void;
  open: () => void;
}

const initial: TimerState = { duration: 90, total: 90, remaining: 90, deadline: 0, running: false, started: false };
const circleLength = 2 * Math.PI * 92;

function savedTimer(key: string): TimerState {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null") as TimerState | null;
    if (!value || !Number.isFinite(value.duration) || value.duration < 15 || value.duration > 600
      || !Number.isFinite(value.total) || value.total < 15 || value.total > 600
      || !Number.isFinite(value.remaining) || value.remaining < 0 || value.remaining > value.total
      || typeof value.running !== "boolean" || typeof value.started !== "boolean"
      || !Number.isFinite(value.deadline) || value.deadline > Date.now() + 600_000) return initial;
    const remaining = value.running ? Math.max(0, Math.ceil((value.deadline - Date.now()) / 1000)) : value.remaining;
    return { ...value, remaining, running: value.running && remaining > 0 };
  } catch { return initial; }
}

export const RestTimer = forwardRef<RestTimerHandle, { storageKey: string }>(function RestTimer({ storageKey }, ref) {
  const { t } = useApp();
  const [state, setState] = useState<TimerState>(initial);
  const [hydrated, setHydrated] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [sound, setSound] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const scrollPosition = useRef("");
  const hadScrollLock = useRef(false);
  const audio = useRef<AudioContext | null>(null);
  const alarmSent = useRef(false);
  const lastOpener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const restored = savedTimer(storageKey);
    setState(restored);
    setHydrated(true);
    alarmSent.current = !restored.running;
  }, [storageKey]);

  useEffect(() => {
    if (!hydrated) return;
    try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch { /* The in-memory timer still works. */ }
  }, [storageKey, state, hydrated]);

  useEffect(() => {
    if (!state.running) return;
    const tick = () => setState((current) => {
      if (!current.running) return current;
      const remaining = Math.max(0, Math.ceil((current.deadline - Date.now()) / 1000));
      return remaining === current.remaining ? current : { ...current, remaining, running: remaining > 0 };
    });
    const interval = window.setInterval(tick, 200);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(interval); document.removeEventListener("visibilitychange", tick); };
  }, [state.running]);

  useEffect(() => {
    if (!state.started || state.running || state.remaining > 0 || alarmSent.current) return;
    alarmSent.current = true;
    setAnnouncement(t("Rest complete. Ready for your next set.", "انتهت الراحة. أنت جاهز للمجموعة التالية."));
    try { navigator.vibrate?.([120, 80, 120]); } catch { /* Vibration is optional. */ }
    if (sound && audio.current) {
      const context = audio.current;
      try {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.frequency.value = 660;
        gain.gain.setValueAtTime(0.12, context.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.5);
        oscillator.connect(gain).connect(context.destination);
        oscillator.start();
        oscillator.stop(context.currentTime + 0.5);
      } catch { /* The visible and vibration alerts remain available. */ }
    }
  }, [state.started, state.running, state.remaining, sound, t]);

  useEffect(() => () => {
    void audio.current?.close().catch(() => undefined);
    if (hadScrollLock.current) document.body.style.overflow = scrollPosition.current;
  }, []);

  const open = () => {
    if (dialog.current?.open) return;
    lastOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    scrollPosition.current = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    hadScrollLock.current = true;
    dialog.current?.showModal();
  };
  const close = () => {
    dialog.current?.close();
    if (hadScrollLock.current) document.body.style.overflow = scrollPosition.current;
    hadScrollLock.current = false;
    lastOpener.current?.focus({ preventScroll: true });
  };
  const prepareAudio = () => {
    try {
      if (!audio.current) audio.current = new AudioContext();
      void audio.current.resume().catch(() => undefined);
    } catch { /* Some browsers do not expose Web Audio. */ }
  };
  const start = (seconds: number) => {
    const duration = Math.max(15, Math.min(600, seconds));
    alarmSent.current = false;
    setAnnouncement("");
    if (sound) prepareAudio();
    setState({ duration, total: duration, remaining: duration, deadline: Date.now() + duration * 1000, running: true, started: true });
    open();
  };
  useImperativeHandle(ref, () => ({ start, open }));

  const toggle = () => {
    alarmSent.current = false;
    if (sound) prepareAudio();
    setState((current) => {
      const remaining = current.remaining || current.duration;
      return current.running
        ? { ...current, remaining: Math.max(0, Math.ceil((current.deadline - Date.now()) / 1000)), running: false, deadline: 0 }
        : { ...current, remaining, total: Math.max(current.total, remaining), running: true, started: true, deadline: Date.now() + remaining * 1000 };
    });
  };
  const extend = () => {
    alarmSent.current = false;
    setState((current) => {
      const remaining = Math.min(600, (current.running ? Math.max(0, Math.ceil((current.deadline - Date.now()) / 1000)) : current.remaining) + 15);
      return { ...current, remaining, total: Math.max(current.total, remaining), deadline: current.running ? Date.now() + remaining * 1000 : 0 };
    });
  };
  const display = `${String(Math.floor(state.remaining / 60)).padStart(2, "0")}:${String(state.remaining % 60).padStart(2, "0")}`;

  return <>
    <div className="gym-timer-summary">
      <span><Timer size={19} /> {t("Rest between sets", "الراحة بين المجموعات")}</span>
      <button className="button button-secondary" type="button" onClick={open}>
        <bdi className="mono" dir="ltr">{display}</bdi> {t("Open timer", "فتح المؤقت")}
      </button>
    </div>
    <dialog ref={dialog} className="rest-modal" aria-labelledby="rest-title" onCancel={(event) => { event.preventDefault(); close(); }} onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div className="rest-modal-content">
        <button type="button" className="button rest-close" onClick={close}><X size={19} /> {t("Back to workout", "العودة للتمرين")}</button>
        <p className="eyebrow">{t("RECOVER / RELOAD", "تعافَ / استعد")}</p>
        <h2 id="rest-title">{t("Make the rest count.", "امنح راحتك حقها.")}</h2>
        <p className="rest-caption">{state.remaining === 0 ? t("Ready when you are.", "أنت جاهز عندما تشعر بالاستعداد.") : t("Breathe. Relax your grip. Reset.", "تنفّس. أرخِ قبضتك. استعد.")}</p>
        <div className={cn("rest-radial", state.remaining === 0 && "rest-finished")}>
          <svg viewBox="0 0 208 208" aria-hidden="true"><circle className="rest-track" cx="104" cy="104" r="92" /><circle className="rest-progress" cx="104" cy="104" r="92" strokeDasharray={circleLength} strokeDashoffset={circleLength * (1 - state.remaining / state.total)} /></svg>
          <div><bdi className="rest-digits" dir="ltr">{display}</bdi><span>{state.running ? t("REST IN PROGRESS", "الراحة جارية") : state.remaining === 0 ? t("REST COMPLETE", "انتهت الراحة") : state.started ? t("TIMER PAUSED", "المؤقت متوقف") : t("TIMER READY", "المؤقت جاهز")}</span></div>
        </div>
        <div className="rest-presets" aria-label={t("Rest duration", "مدة الراحة")}>
          {[60, 90, 120].map((duration) => <button type="button" className="button" key={duration} aria-pressed={state.duration === duration} onClick={() => {
            alarmSent.current = false;
            setState({ duration, total: duration, remaining: duration, deadline: state.running ? Date.now() + duration * 1000 : 0, running: state.running, started: state.started });
          }}><bdi dir="ltr">{duration}s</bdi></button>)}
        </div>
        <div className="rest-actions">
          <button type="button" className="button button-primary" onClick={toggle}>{state.running ? <Pause size={18} /> : <Play size={18} />}{state.running ? t("Pause", "إيقاف مؤقت") : state.remaining === 0 ? t("Start again", "ابدأ مجددًا") : t("Start / resume", "بدء / متابعة")}</button>
          <button type="button" className="button" onClick={extend} disabled={state.remaining >= 600}><Plus size={18} /><bdi dir="ltr">15s</bdi></button>
          <button type="button" className="button" onClick={() => { alarmSent.current = false; setState({ ...initial, duration: state.duration, total: state.duration, remaining: state.duration }); }}><RotateCcw size={17} />{t("Reset", "إعادة ضبط")}</button>
        </div>
        <button type="button" className="button rest-skip" onClick={() => { alarmSent.current = true; setState((current) => ({ ...current, remaining: 0, running: false, started: true, deadline: 0 })); close(); }}>{t("Skip rest →", "تخطَّ الراحة ←")}</button>
        <button type="button" className="button rest-sound" aria-pressed={sound} onClick={() => { if (!sound) prepareAudio(); setSound(!sound); }}>{sound ? t("Sound on", "الصوت مفعّل") : t("Enable sound alert", "تفعيل التنبيه الصوتي")}</button>
      </div>
    </dialog>
    <p className="gym-sr-only" role="status">{announcement}</p>
  </>;
});
