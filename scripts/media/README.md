# Local exercise and editorial media

Run these commands from the repository root with Node.js 20.9 or newer:

```powershell
npm run media:fetch -- --concurrency=8
npm run media:verify
npx tsx scripts/media/fetch-editorial.ts
npx tsx scripts/media/build-anatomy.ts
npx tsx scripts/rag/ingest.ts --exercises-only --dry-run
```

The exercise importer fetches the official `free-exercise-db` JSON and keeps every source exercise. It retries transient failures, limits downloads to 1–16 concurrent workers, resumes existing valid JPEGs, and publishes the generated catalog only after all supplied photos validate. `media:verify` checks the public and application catalogs agree, stable curated slugs, alternative links, complete photo pairs, JPEG signatures, sizes and SHA-256 checksums.

The current snapshot has **880 source exercises**, **six retained IronPulse movements**, and **1,746 original JPEGs** (873 start/end pairs; approximately 94.1 MiB). Seven source exercises have no photographs and five have no written instructions; their IDs are recorded in `public/exercises/manifest.json`. The six unmatched curated movements also have no source photography. Missing assets remain explicit instead of showing another movement. Exercise originals retain their upstream resolution; the six separate Unsplash editorial photographs have a 2,200-pixel long edge.

The importer writes `src/data/exercises-full.json`, the identical `public/exercises/catalog.json`, translation dictionaries, and `/exercises/<slug>/{0,1}.jpg` assets. `exercises-curated.json` preserves the existing 60 movements and their plan references. English names and available source instructions remain intact. Arabic muscle/equipment labels and movement cues are deterministic translations; `translation_status` distinguishes these from the authored core. Automated contraindications and candidate alternatives require screening against the user's complete restrictions. New movements require load calibration.

## Supabase

Apply the reviewed media migration `supabase/migrations/0004_exercise_media_catalog.sql` after its prerequisites, and `0006_exercise_rep_units.sql` to support older deployed schemas. Then seed through the existing CLI login:

```powershell
npx tsx scripts/rag/ingest.ts --exercises-only --remote=hlxamsxcbdrqughmoigh
```

This performs a transactional upsert by slug, preserving existing exercise UUIDs. It makes no embedding requests. See `scripts/rag/README.md` for REST credentials and separate research ingestion.

## Offline use

Open `/exercises` while connected. IndexedDB seeds all 886 records and supports English/Arabic search plus muscle, equipment and difficulty filters. The service worker downloads actual local photo bytes with bounded concurrency and retry/resume. Wait for **All exercise photos saved for offline use** before relying on the complete photo library without a connection. Storage limits or interrupted downloads show a resumable status; caching image URLs alone does not make a photograph available offline. Subsequent page loads refresh the catalog when its content changes without replacing workout references.

## Sources and licenses

- Exercise dataset and photos: [free-exercise-db](https://github.com/yuhonas/free-exercise-db), Unlicense. License, source URLs and photo checksums are retained in `public/exercises/`.
- Editorial photography: Unsplash License. Exact CDN URLs, dimensions and checksums are in `public/images/editorial/manifest.json`.
- Anatomy: `react-body-highlighter` 2.0.5, MIT. `build-anatomy.ts` vendors the original front/back polygon coordinates and the license to `public/anatomy/`, and updates the demo's keyboard-accessible muscle map. This is a training selector, not a diagnostic chart.

The demo supports both `/demo` and opening `demo/ui-preview.html` directly. Both use the same local exercise photographs, editorial assets and vendored anatomy; web fonts have system fallbacks when disconnected.
