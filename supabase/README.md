# Supabase

The linked IronPulse AI project is `hlxamsxcbdrqughmoigh`. Keep `config.jsonc` and migrations in version control; `.temp/` contains local CLI state and must stay ignored.

The installed CLI is Supabase 3.6.0. Its database commands target the local stack by default. Explicitly select the remote project when reviewing or applying hosted migrations:

```powershell
npx supabase db push --remote=hlxamsxcbdrqughmoigh --dry-run
npx supabase db push --remote=hlxamsxcbdrqughmoigh --yes
npx supabase db lint --remote=hlxamsxcbdrqughmoigh --schema public --fail-on error
```

On December 12, 2026, the push completed successfully with the existing CLI login and no database password prompt. Read-only migration-history verification confirmed both `0001_init_security_and_schema.sql` and `0002_rag_and_exercises.sql` were applied. Remote lint reported no schema errors. All nine application tables have RLS enabled; the workout-log write policy also requires ownership of any referenced workout plan. RAG documents and their retrieval function are inaccessible to browser roles.

The media pipeline subsequently verified migrations through `0005`, applied the additive `0006_exercise_rep_units.sql` repair, and seeded 886 exercises through the CLI without a password prompt or embedding requests. Remote readback confirmed 880 `free-exercise-db` rows with 1,746 local image paths and six retained curated rows; all 886 have repetition units. The repair is needed because the deployed version of `0002` predates that column. Existing exercise UUIDs are preserved by the slug upsert. See [`scripts/media/README.md`](../scripts/media/README.md) for download and offline verification commands.

Run remote CLI database commands sequentially: commands that initialise temporary login roles can interfere with concurrent connections. If a later command requires the project database password, use a masked PowerShell prompt and remove the temporary environment value afterward:

```powershell
$supabaseDbCredential = [System.Net.NetworkCredential]::new('', (Read-Host 'Supabase database password' -AsSecureString))
try {
    $env:SUPABASE_DB_PASSWORD = $supabaseDbCredential.Password
    npx supabase db push --remote=hlxamsxcbdrqughmoigh --yes
} finally {
    Remove-Item Env:SUPABASE_DB_PASSWORD -ErrorAction SilentlyContinue
    $supabaseDbCredential = $null
}
```

Review any newly created migration before running another push. The CLI applies all pending migration files, including files added by another process after a previous dry run.

See the [Supabase local development guide](https://supabase.com/docs/guides/local-development) for local-stack setup.
