import { cookies } from "next/headers";
import { LoginPanel } from "@/components/auth/LoginPanel";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; attempt?: string; next?: string }> }) {
  const params = await searchParams;
  const cookieStore = await cookies();
  const failed = (params.error === "oauth_callback" || params.error === "profile_setup")
    && Boolean(params.attempt && params.attempt === cookieStore.get("ironpulse-oauth-error")?.value);
  return <LoginPanel next={params.next} failed={failed} />;
}
