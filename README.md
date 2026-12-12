# IronPulse AI

IronPulse AI is an offline-first training companion. Phase 1 establishes the visual prototype, Google OAuth with Supabase PKCE, owner-scoped database policies, and a local Dexie store with a reconnect sync queue.

## Review the visual demo

- Open `demo/ui-preview.html` directly in a browser for the standalone prototype.
- Or run `npm install` and `npm run dev`, then open [http://localhost:3000/demo](http://localhost:3000/demo).

The **Kinetic Lab** demo uses Electric Lime (`#CCFF00`), IBM Plex Sans Arabic, Plus Jakarta Sans, and JetBrains Mono. Its responsive bento grid includes a live workout and rest timer, an interactive muscle map, daily water and creatine trackers, and a sample AI Coach drawer. Switch between English and Arabic or enable the larger, high-contrast Senior Mode. Preferences and training interactions persist in that browser. Coaching uses local sample responses; hosted sign-in opens the app's `/login` page.

The approved tokens, typography, bilingual rules, and accessibility requirements are saved in [`.agent/DESIGN_SYSTEM.md`](.agent/DESIGN_SYSTEM.md). The root `.editorconfig` specifies UTF-8 without BOM and LF line endings. Google Fonts load from their CDN when connected; system font fallbacks keep the interface usable offline.

## Local setup

Use Node.js 20.9 or newer. Copy `.env.example` to `.env.local`, fill the values described below, then restart the dev server after changing environment settings.

```powershell
Copy-Item .env.example .env.local
npm install
npm run dev
```

The two `NEXT_PUBLIC_SUPABASE_*` values are the Supabase project URL and anon/publishable key. The service role, Google client secret, Gemini key, and Groq key are server-only values. Never add `NEXT_PUBLIC_` to a secret.

## Enable Google sign-in

1. Create or open a Supabase project. In **Project Settings → API**, copy the Project URL and anon/publishable key into `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` in `.env.local`. Keep the service role key in `SUPABASE_SERVICE_ROLE_KEY` only.
2. In Google Cloud Console, create an OAuth client with application type **Web application**. Add `http://localhost:3000` as an authorized JavaScript origin. Add the Supabase callback shown in the provider setup, in the form `https://<project-ref>.supabase.co/auth/v1/callback`, as an authorized redirect URI.
3. Copy the Google client ID and client secret into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env.local`. These variables are documented for local configuration and are not read by browser code.
4. In the Supabase Dashboard, open **Authentication → Sign In / Providers → Google**, enable Google, and paste the same client ID and client secret. Save the provider.
5. In Supabase **Authentication → URL Configuration**, set the Site URL to `http://localhost:3000` and add `http://localhost:3000/auth/callback` to the allowed redirect URLs. For production, add the deployed origin and callback there and to the Google OAuth client.
6. Paste `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, and `GROQ_API_KEY` into `.env.local` only if you have those credentials. The Phase 1 app does not expose or use them from client code.
7. Apply the migrations using the remote commands in [`supabase/README.md`](supabase/README.md), then use **Continue with Google** on `/login`. The linked project `hlxamsxcbdrqughmoigh` already has migrations `0001` and `0002` applied and passed remote schema lint on December 12, 2026.

Authentication uses the Supabase Google provider only and exchanges the PKCE authorization code through `/auth/callback`. The migration enables RLS across the user data tables. Public exercise rows are read-only to browser roles; RAG documents have no browser policy.

## Offline foundation

The app seeds a bilingual local exercise catalog in IndexedDB, stores workout sets and daily tracker snapshots locally, and queues owner-scoped writes. When connectivity returns, queued writes go through the signed-in browser Supabase client and remain subject to RLS. The service worker caches the app shell and demo assets. A first visit needs a connection so the browser can install the service worker and cache the shell.

## Verification

```powershell
npm run build
npx tsc --noEmit
```

`.env*` is ignored by Git, with `.env.example` explicitly kept as the safe template.
