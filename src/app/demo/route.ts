import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { headers } from "next/headers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const nonce = (await headers()).get("x-nonce");
  const html = await readFile(join(process.cwd(), "demo", "ui-preview.html"), "utf8");
  // Middleware supplies a fresh nonce so edits to the standalone preview cannot
  // silently break its interactions by invalidating a hardcoded script hash.
  const body = nonce && /^[A-Za-z0-9+/=]+$/.test(nonce)
    ? html.replace(/<script\b/g, `<script nonce="${nonce}"`)
    : html;

  return new Response(body, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store, max-age=0",
    },
  });
}
