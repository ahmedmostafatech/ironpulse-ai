import Link from "next/link";
import { Activity, Dumbbell, Droplets } from "lucide-react";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const displayName = user?.user_metadata?.full_name ?? user?.user_metadata?.name ?? "Athlete";

  return (
    <main className="min-h-screen bg-[#09090b] px-5 py-12 text-zinc-50 sm:px-10">
      <div className="mx-auto max-w-4xl">
        <Link href="/" className="flex items-center gap-3 font-bold tracking-wide"><span className="grid size-10 place-items-center rounded-xl border border-lime-200/20 bg-lime-200/10 text-lime-200"><Activity size={21} /></span> IRONPULSE <span className="font-normal text-zinc-400">AI</span></Link>
        <h1 className="mt-14 text-4xl font-semibold tracking-tight">Welcome, {displayName}</h1>
        <p className="mt-3 text-zinc-400">Your training space is ready. Your local demo data works offline.</p>
        <div className="mt-9 grid gap-4 sm:grid-cols-2"><Link href="/demo" className="rounded-2xl border border-white/10 bg-white/[.04] p-5 transition hover:border-lime-200/30"><Dumbbell className="text-lime-200" /><h2 className="mt-4 font-semibold">Open training preview</h2><p className="mt-1 text-sm text-zinc-400">Explore workouts, sets and your coach.</p></Link><Link href="/demo" className="rounded-2xl border border-white/10 bg-white/[.04] p-5 transition hover:border-lime-200/30"><Droplets className="text-sky-300" /><h2 className="mt-4 font-semibold">Daily trackers</h2><p className="mt-1 text-sm text-zinc-400">Hydration, Creatine 5g and macros.</p></Link></div>
      </div>
    </main>
  );
}
