# IronPulse AI

IronPulse AI is an offline-first Next.js training application. The Kinetic Lab interface connects Google OAuth, personalized plan generation, owner-scoped Supabase data, and Dexie with background synchronization.

The production routes are `/` (Train / Recover / Fuel landing and Google sign-in), `/onboarding` (four-step family and health wizard), `/dashboard` (readiness, workouts and daily habits), `/workout/[id]` (set logging, screened swaps and rest timer), and `/exercises` (searchable bilingual exercise library). The coach drawer calls `/api/ai/coach` and syncs cited conversations to the signed-in user's account and device. Readiness is a local self check-in, not a medical measurement.

The repository includes 886 exercise records and 1,746 verified local start/end photographs. Missing source photos are explicitly marked. See `public/exercises/ATTRIBUTION.md` and `public/images/editorial/LICENSE.md` for provenance. Run `npm run media:verify` to verify local files or `npm run media:fetch` to restore them. The [media pipeline guide](scripts/media/README.md) covers reproducible downloads, anatomy assets, Supabase seeding and saving active plan photos offline. See the [project roadmap](PROJECT_ROADMAP.md) for performance measurements, the coach investigation and upcoming phases.

## Review the visual demo

- Open `demo/ui-preview.html` directly in a browser for the standalone prototype.
- The retired `/demo` URL redirects to the production landing page.

The **Kinetic Lab** demo uses Electric Lime (`#CCFF00`), IBM Plex Sans Arabic, Plus Jakarta Sans, and JetBrains Mono. Its responsive bento grid includes a live workout and rest timer, an interactive muscle map, daily water and creatine trackers, and a sample AI Coach drawer. Switch between English and Arabic or enable the larger, high-contrast Senior Mode. Preferences and training interactions persist in that browser. Coaching uses local sample responses; hosted sign-in opens the app's `/login` page.

Phase 1A supplies shared semantic colors, font stacks, radii, and control sizes in [`src/app/tokens.css`](src/app/tokens.css). IBM Plex Sans Arabic renders Arabic copy with natural spacing and generous line height, Plus Jakarta Sans renders explicit English text, and JetBrains Mono renders numeric data. Cards, inputs, dialogs, hydration, status messages, and the exercise library share the same theme tokens.

Phase 1B uses one 64px [`SiteHeader`](src/components/app/SiteHeader.tsx) across application pages. Public pages show the logo and **ابدأ دلوقتي**. Signed-in training pages provide an account menu with logout, Senior Mode, coaching and an option to save plan photos. The app stays dark, including when an older device or account preference requested light mode. A CSP-nonced bootstrap applies Senior Mode before paint. A shared footer links to `/about` for exercise, editorial photo, and anatomy credits.

The approved tokens, typography, bilingual rules, and accessibility requirements are saved in [`.agent/DESIGN_SYSTEM.md`](.agent/DESIGN_SYSTEM.md). The root `.editorconfig` specifies UTF-8 without BOM and LF line endings. Google Fonts load directly from their CDN when connected. System fonts provide offline fallbacks. The original bilingual prototype remains available as `demo/ui-preview.html` for local reference.

## Local setup

Use Node.js 20.9 or newer. Copy `.env.example` to `.env.local`, fill the values described below, then restart the dev server after changing environment settings.

```powershell
Copy-Item .env.example .env.local
npm install
npm run dev
```

The two `NEXT_PUBLIC_SUPABASE_*` values are the Supabase project URL and anon/publishable key. `SUPABASE_URL` is the same project URL for server and ingestion use. The service role and Gemini key are server-only values. Never add `NEXT_PUBLIC_` to a secret. Dependencies are installed at the repository root; there are no nested application manifests.

Apply migrations `0001` through `0007` from `supabase/migrations/`. Migration `0003` adds profile preferences, `0004` adds media metadata, `0005` installs the idempotent offline mutation RPC, `0006` adds repetition units on older deployed schemas, and `0007` adds owner-only coach history. Validate the bundled corpus and catalog with `npx tsx scripts/rag/ingest.ts --dry-run`, then follow `scripts/rag/README.md` to ingest exercises and the 30 research papers using your server credentials. AI generation requires a populated exercise catalog, matching pgvector embeddings, and `GEMINI_API_KEY`; failures are displayed with a retry action. No sample AI responses are substituted.

## Enable Google sign-in

1. Create or open a Supabase project. In **Project Settings → API**, copy the Project URL and anon/publishable key into `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` in `.env.local`. Keep the service role key in `SUPABASE_SERVICE_ROLE_KEY` only.
2. In Google Cloud Console, create an OAuth client with application type **Web application**. Add `http://localhost:3000` as an authorized JavaScript origin. Add the Supabase callback shown in the provider setup, in the form `https://<project-ref>.supabase.co/auth/v1/callback`, as an authorized redirect URI.
3. Copy the Google client ID and client secret into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env.local`. These variables are documented for local configuration and are not read by browser code.
4. In the Supabase Dashboard, open **Authentication → Sign In / Providers → Google**, enable Google, and paste the same client ID and client secret. Save the provider.
5. In Supabase **Authentication → URL Configuration**, set the Site URL to `http://localhost:3000` and add `http://localhost:3000/auth/callback` to the allowed redirect URLs. For production, add the deployed origin and callback there and to the Google OAuth client.
6. Set `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `GEMINI_API_KEY` in `.env.local`. These values are used only on the server. `GROQ_API_KEY` is optional and unused by the current Gemini endpoints.
7. Apply the migrations using the commands in [`supabase/README.md`](supabase/README.md), ingest the catalog and research corpus, then use **Continue with Google**. New accounts enter onboarding; returning accounts reach the requested training page. The app integration work does not deploy migrations or ingest data into a remote project automatically.

Authentication uses the Supabase Google provider only and exchanges the PKCE authorization code through `/auth/callback`. The migration enables RLS across the user data tables. Public exercise rows are read-only to browser roles; RAG documents have no browser policy.

## Offline foundation

The app seeds a bilingual exercise catalog in IndexedDB, stores completed sets and daily habits locally, and queues owner-scoped writes. Set undo uses an immediate local tombstone and a retryable remote deletion. Network activity happens after local transactions commit; actual commit timing is shown in gym mode and depends on device/browser performance.

When connectivity returns, queued writes use the signed-in browser Supabase client under RLS. Profile edits remain dirty in IndexedDB until acknowledged; Senior Mode persists on the device and production stays dark. Arabic/RTL is the default; the account menu offers Arabic and English/LTR, with owner-scoped profile persistence and display-only public/offline preferences. Nutrition and the shared account controls follow that choice; this does not claim translation of every legacy page. New sign-ins hydrate the account's active plan, recent logs and tracker values. Data from one owner is never reassigned to another account.

The service worker caches anonymous shells, static assets and images on demand. The library shows 20 exercises at a time and requests thumbnails as cards enter view. To save the available start and end photos for your active plan, open the account menu while connected and select **حفظ تمارين خطتي للأوفلاين**. Selecting it again retries missing photos.

Supabase, other external requests and API calls bypass the worker. After a connected dashboard or workout visit, offline navigation uses a generic `/offline` shell that reads the cached local session and IndexedDB. Private server responses and API results never enter Cache Storage. Plan generation returns a temporary draft. Approving the edited plan and saving changes from the dashboard require a connection. The coach uses profile information, health restrictions, the active plan, recent sets and up to 10 previous messages. You can read and clear existing conversations offline. Sending a question needs a connection.

Senior profiles enable larger high-contrast controls. Youth plans use screened beginner bodyweight exercises, limited frequency and supervised technique guidance. Starting kilograms are catalog estimates or explicit calibration placeholders; youth and medical profiles receive individual nutrition guidance rather than restrictive automated targets.

## Verification

```powershell
npm run build
npx tsc --noEmit
node --test src/lib/app/display-preferences.test.cjs src/lib/app/plan-editor.test.cjs
node src/lib/offline/exercise-media.test.cjs
node src/lib/offline/plan-photos.test.cjs
npm exec --yes --package=fake-indexeddb --package=tsx -- node src/lib/offline/exercise-catalog.test.cjs
npm run media:verify
node --test src/app/api/ai/_lib/api-security.test.cjs
npm exec --yes --package=fake-indexeddb --package=tsx -- node src/lib/offline/sync-engine.test.cjs
npm exec --yes --package=fake-indexeddb --package=tsx -- node src/lib/offline/coach-history.test.cjs
```

`.env*` is ignored by Git, with `.env.example` explicitly kept as the safe template.
