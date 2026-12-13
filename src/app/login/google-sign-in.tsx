"use client";

import { useSearchParams } from "next/navigation";
import { GoogleOAuthButton } from "@/components/auth/GoogleOAuthButton";

export function GoogleSignIn() {
  const searchParams = useSearchParams();
  return <GoogleOAuthButton next={searchParams.get("next") ?? undefined} />;
}
