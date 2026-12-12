import Link from "next/link";
import { Activity, ArrowUpRight, Dumbbell, ShieldCheck, WifiOff } from "lucide-react";

export default function HomePage() {
  return (
    <main className="min-h-screen bg-[radial-gradient(ellipse_at_75%_0%,rgba(196,242,101,.12),transparent_38%),#09090b] px-5 py-12 text-zinc-50 sm:px-10">
      <div className="mx-auto flex min-h-[80vh] max-w-5xl flex-col justify-between">
        <header className="flex items-center justify-between">
          <a className="flex items-center gap-3 font-bold tracking-wide" href="/">
            <span className="grid size-10 place-items-center rounded-xl border border-lime-200/20 bg-lime-200/10 text-lime-200"><Activity size={21} /></span>
            IRONPULSE <span className="font-normal text-zinc-400">AI</span>
          </a>
          <Link href="/login" className="rounded-xl border border-white/10 px-4 py-2.5 text-sm text-zinc-300 transition hover:border-lime-200/40 hover:text-white">Continue with Google</Link>
        </header>
        <section className="max-w-3xl py-24">
          <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-lime-200/20 bg-lime-200/5 px-3 py-1.5 text-xs text-lime-100"><WifiOff size={14} /> Built to work without a signal</div>
          <h1 className="max-w-2xl text-5xl font-semibold tracking-[-.055em] sm:text-7xl">Train with clarity.<br /><span className="text-lime-200">Progress with care.</span></h1>
          <p className="mt-6 max-w-xl text-base leading-7 text-zinc-400">A thoughtful training companion for your routines, daily habits, and long-term progress. Your gym session stays ready, even offline.</p>
          <div className="mt-9 flex flex-wrap gap-3">
            <Link href="/demo" className="inline-flex items-center gap-2 rounded-xl bg-lime-200 px-5 py-3 font-semibold text-zinc-950 transition hover:bg-lime-100">Explore the interactive demo <ArrowUpRight size={17} /></Link>
            <Link href="/login" className="inline-flex items-center gap-2 rounded-xl border border-white/10 px-5 py-3 font-medium text-zinc-200 transition hover:border-white/25"><Dumbbell size={17} /> Sign in to your training space</Link>
          </div>
        </section>
        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-5 text-xs text-zinc-500"><span className="inline-flex items-center gap-2"><ShieldCheck size={14} className="text-lime-200" /> Your health data stays yours</span><span>Phase 1 · Foundation preview</span></footer>
      </div>
    </main>
  );
}
