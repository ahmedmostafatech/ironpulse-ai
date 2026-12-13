import { LoginPanel } from "@/components/auth/LoginPanel";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; next?: string }> }) {
  const params = await searchParams;
  return <LoginPanel next={params.next} failed={Boolean(params.error)} />;
}
