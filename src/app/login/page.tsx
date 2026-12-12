import Link from "next/link";
import { Suspense } from "react";
import { Activity, ArrowLeft, ShieldCheck, WifiOff } from "lucide-react";
import { GoogleSignIn } from "./google-sign-in";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const params = await searchParams;
  return (
    <main className="grid min-h-screen place-items-center bg-[radial-gradient(ellipse_at_75%_0%,rgba(196,242,101,.12),transparent_38%),#09090b] px-5 py-12 text-zinc-50">
      <div className="w-full max-w-md">
        <Link href="/" className="mb-8 inline-flex items-center gap-2 text-sm text-zinc-400 transition hover:text-white"><ArrowLeft size={16} /> Back to IronPulse</Link>
        <section className="rounded-3xl border border-white/10 bg-zinc-900/75 p-7 shadow-2xl shadow-black/30 backdrop-blur-xl sm:p-9">
          <div className="mb-7 grid size-12 place-items-center rounded-2xl border border-lime-200/20 bg-lime-200/10 text-lime-200"><Activity size={24} /></div>
          <div className="text-xs font-bold uppercase tracking-[.16em] text-lime-200">IRONPULSE AI</div>
          <h1 className="mt-3 text-3xl font-semibold tracking-[-.04em]">Your training, in sync.</h1>
          <p className="mt-3 text-sm leading-6 text-zinc-400">Sign in with Google to back up your plan and progress across devices. Your workout remains available offline.</p>
          {params.error && <p role="status" className="mt-5 rounded-xl border border-amber-300/20 bg-amber-200/5 px-3 py-2 text-sm text-amber-100">Google sign-in could not be completed. Please try again.</p>}
          <div className="mt-7"><Suspense fallback={<div className="h-12 animate-pulse rounded-xl bg-white/10" />}><GoogleSignIn /></Suspense></div>
          <div className="mt-6 flex items-center justify-center gap-5 border-t border-white/10 pt-5 text-[11px] text-zinc-500"><span className="inline-flex items-center gap-1.5"><ShieldCheck size={13} className="text-lime-200" /> Private by design</span><span className="inline-flex items-center gap-1.5"><WifiOff size={13} /> Offline ready</span></div>
        </section>
        <p className="mt-5 text-center text-xs leading-5 text-zinc-500">Google sign-in only · No passwords to remember</p>
      </div>
    </main>
  );
}
