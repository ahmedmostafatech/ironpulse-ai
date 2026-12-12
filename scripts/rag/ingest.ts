/** Server-only corpus ingestion. No secrets or network are needed for --dry-run. */
import { readFile } from "node:fs/promises";
import { loadEnvFile } from "node:process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DIMENSIONS = 768;
const MUSCLES = ["Chest", "Back", "Shoulders", "Biceps", "Triceps", "Quads", "Hamstrings", "Glutes", "Calves", "Core"];
const LOAD_UNITS = ["total_external_kg", "per_hand_kg", "added_kg", "assistance_kg"];
const INJURY_TAGS = ["lower_back", "knee_pain", "shoulder_impingement", "elbow_pain", "wrist_pain", "hip_pain", "ankle_achilles", "balance_limitations"];
const MODELS = ["gemini-embedding-001", "text-embedding-004"];

type JsonRecord = Record<string, unknown>;
type Chunk = JsonRecord & {
  id: string;
  title: string;
  authors_or_org: string;
  year: number;
  topic: string;
  evidence_level: string;
  content_en: string;
  content_ar: string;
  citation_label: string;
  source_url?: string | null;
  applies_to: string[];
};
type Exercise = JsonRecord & {
  slug: string;
  name_en: string;
  name_ar: string;
  primary_muscle: string;
  secondary_muscles: string[];
  equipment: string[];
  movement_pattern: string;
  difficulty: string;
  contraindications: string[];
  safe_alternatives: string[];
  cues_ar: string[];
  bodyweight_multiplier_male: number;
  bodyweight_multiplier_female: number;
  load_unit: string;
  load_increment_kg: number;
  rep_unit: string;
};

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function record(value: unknown, label: string): asserts value is JsonRecord {
  assert(typeof value === "object" && value !== null && !Array.isArray(value), `${label}: expected an object`);
}

function string(value: unknown, label: string): asserts value is string {
  assert(typeof value === "string" && value.trim().length > 0, `${label}: expected a nonempty string`);
}

function strings(value: unknown, label: string): asserts value is string[] {
  assert(Array.isArray(value) && value.every((item) => typeof item === "string" && item.trim().length > 0), `${label}: expected a string array`);
  assert(new Set(value).size === value.length, `${label}: duplicate values`);
}

function finite(value: unknown, label: string, min: number, max: number): asserts value is number {
  assert(typeof value === "number" && Number.isFinite(value) && value >= min && value <= max, `${label}: expected a finite number between ${min} and ${max}`);
}

function validateChunks(value: unknown): Chunk[] {
  assert(Array.isArray(value) && value.length > 0, "chunks.json must be a nonempty array");
  const ids = new Set<string>();
  for (const [index, chunk] of value.entries()) {
    const label = `chunks[${index}]`;
    record(chunk, label);
    for (const key of ["id", "title", "authors_or_org", "topic", "evidence_level", "content_en", "content_ar", "citation_label"]) {
      string(chunk[key], `${label}.${key}`);
    }
    const id = chunk.id as string;
    assert(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id), `${label}.id: use a stable lowercase slug`);
    assert(!ids.has(id), `${label}.id: duplicate ${id}`);
    ids.add(id);
    finite(chunk.year, `${label}.year`, 1900, new Date().getUTCFullYear());
    assert(Number.isInteger(chunk.year), `${label}.year: expected an integer`);
    strings(chunk.applies_to, `${label}.applies_to`);
    assert(/[\u0600-\u06ff]/.test(chunk.content_ar as string), `${label}.content_ar: missing Arabic text`);
    if (chunk.source_url !== undefined && chunk.source_url !== null) {
      string(chunk.source_url, `${label}.source_url`);
      const url = new URL(chunk.source_url);
      assert(url.protocol === "https:", `${label}.source_url: use an HTTPS citation URL`);
    }
    // Conservative bilingual payload cap: avoid silently embedding truncated evidence.
    assert(embeddingText(chunk as Chunk).length <= 10_000, `${label}: split this chunk; embedding text exceeds 10,000 characters`);
  }
  return value as Chunk[];
}

function validateExercises(value: unknown): Exercise[] {
  assert(Array.isArray(value) && value.length === 60, "exercises-full.json must contain exactly 60 exercises");
  const slugs = new Set<string>();
  const counts = new Map(MUSCLES.map((muscle) => [muscle, 0]));
  for (const [index, exercise] of value.entries()) {
    const label = `exercises[${index}]`;
    record(exercise, label);
    for (const key of ["slug", "name_en", "name_ar", "primary_muscle", "movement_pattern", "difficulty", "load_unit", "rep_unit"]) {
      string(exercise[key], `${label}.${key}`);
    }
    const slug = exercise.slug as string;
    assert(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug), `${label}.slug: invalid slug`);
    assert(!slugs.has(slug), `${label}.slug: duplicate ${slug}`);
    slugs.add(slug);
    assert(MUSCLES.includes(exercise.primary_muscle as string), `${label}.primary_muscle: unknown muscle`);
    counts.set(exercise.primary_muscle as string, (counts.get(exercise.primary_muscle as string) ?? 0) + 1);
    for (const key of ["secondary_muscles", "equipment", "contraindications", "safe_alternatives", "cues_ar"]) {
      strings(exercise[key], `${label}.${key}`);
    }
    assert((exercise.secondary_muscles as string[]).every((muscle) => MUSCLES.includes(muscle)), `${label}.secondary_muscles: unknown muscle`);
    assert((exercise.contraindications as string[]).every((tag) => INJURY_TAGS.includes(tag)), `${label}.contraindications: unknown injury tag`);
    assert((exercise.cues_ar as string[]).length === 3 && (exercise.cues_ar as string[]).every((cue) => /[\u0600-\u06ff]/.test(cue)), `${label}.cues_ar: expected exactly three Arabic cues`);
    assert(["beginner", "intermediate", "advanced"].includes(exercise.difficulty as string), `${label}.difficulty: unknown value`);
    assert(LOAD_UNITS.includes(exercise.load_unit as string), `${label}.load_unit: unknown value`);
    assert(["repetitions", "seconds"].includes(exercise.rep_unit as string), `${label}.rep_unit: unknown value`);
    finite(exercise.bodyweight_multiplier_male, `${label}.bodyweight_multiplier_male`, 0, 2);
    finite(exercise.bodyweight_multiplier_female, `${label}.bodyweight_multiplier_female`, 0, 2);
    finite(exercise.load_increment_kg, `${label}.load_increment_kg`, 0.001, 20);
  }
  for (const exercise of value as Exercise[]) {
    for (const alternative of exercise.safe_alternatives) {
      assert(slugs.has(alternative) && alternative !== exercise.slug, `${exercise.slug}: invalid alternative ${alternative}`);
    }
  }
  for (const [muscle, count] of counts) assert(count > 0, `Missing primary-muscle coverage for ${muscle}`);
  return value as Exercise[];
}

function embeddingText(chunk: Chunk): string {
  return `${chunk.title}\nTopic: ${chunk.topic}\n${chunk.content_en}\n${chunk.content_ar}`;
}

function normalizedEmbedding(value: unknown, label: string): number[] {
  assert(Array.isArray(value) && value.length === DIMENSIONS, `${label}: expected ${DIMENSIONS} embedding dimensions`);
  assert(value.every((item) => typeof item === "number" && Number.isFinite(item)), `${label}: embedding contains nonfinite values`);
  const numbers = value as number[];
  const norm = Math.hypot(...numbers);
  assert(Number.isFinite(norm) && norm > 0, `${label}: embedding has zero or invalid norm`);
  return numbers.map((item) => item / norm);
}

function wait(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

// Never include endpoint URLs, API response bodies, or credentials in diagnostics.
async function requestJson(label: string, url: string, init: RequestInit): Promise<unknown> {
  const attempts = 5;
  for (let attempt = 0; attempt < attempts; attempt++) {
    let response: Response;
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(45_000) });
    } catch {
      if (attempt + 1 === attempts) throw new Error(`${label}: network/timeout failure after ${attempts} attempts`);
      await wait(Math.min(1000 * 2 ** attempt, 15_000));
      continue;
    }
    if (response.ok) {
      const body = await response.text();
      if (!body) return null;
      try { return JSON.parse(body) as unknown; } catch { throw new Error(`${label}: invalid JSON response`); }
    }
    const transient = response.status === 429 || response.status === 408 || response.status >= 500;
    if (transient && attempt + 1 < attempts) {
      const seconds = Number(response.headers.get("retry-after"));
      const delay = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, 30_000) : Math.min(1000 * 2 ** attempt, 15_000);
      await response.arrayBuffer();
      await wait(delay);
      continue;
    }
    const hint = response.status === 401 || response.status === 403
      ? "check server credentials and database privileges"
      : response.status === 404 ? "check model availability or apply migration 0002"
      : response.status === 400 || response.status === 409 ? "check model input, migration 0002, and conflict indexes"
      : "check provider status and quota";
    throw new Error(`${label}: HTTP ${response.status}; ${hint}`);
  }
  throw new Error(`${label}: request failed`);
}

async function embedChunks(chunks: Chunk[], model: string, apiKey: string): Promise<number[][]> {
  const vectors: number[][] = [];
  for (let offset = 0; offset < chunks.length; offset += 16) {
    const batch = chunks.slice(offset, offset + 16);
    const result = await requestJson("Gemini embeddings", `https://generativelanguage.googleapis.com/v1beta/models/${model}:batchEmbedContents`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({ requests: batch.map((chunk) => ({
        model: `models/${model}`,
        taskType: "RETRIEVAL_DOCUMENT",
        title: chunk.title,
        content: { parts: [{ text: embeddingText(chunk) }] },
        outputDimensionality: DIMENSIONS,
      })) }),
    });
    record(result, "Gemini response");
    assert(Array.isArray(result.embeddings) && result.embeddings.length === batch.length, "Gemini response: embedding count mismatch");
    for (const [index, embedding] of result.embeddings.entries()) {
      record(embedding, "Gemini embedding");
      vectors.push(normalizedEmbedding(embedding.values, batch[index].id));
    }
    console.log(`Embedded ${vectors.length}/${chunks.length} chunks (${model}, ${DIMENSIONS} dimensions).`);
  }
  return vectors;
}

async function upsert(table: string, conflict: string, rows: JsonRecord[], url: string, key: string): Promise<void> {
  for (let offset = 0; offset < rows.length; offset += 50) {
    await requestJson(`Supabase ${table} upsert`, `${url}/rest/v1/${table}?on_conflict=${conflict}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        apikey: key,
        authorization: `Bearer ${key}`,
        prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify(rows.slice(offset, offset + 50)),
    });
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  assert(args.every((arg) => arg === "--dry-run"), "Usage: npx tsx scripts/rag/ingest.ts [--dry-run]");
  const dryRun = args.includes("--dry-run");
  const [chunkText, exerciseText] = await Promise.all([
    readFile(resolve(ROOT, "src/data/research-corpus/chunks.json"), "utf8"),
    readFile(resolve(ROOT, "src/data/exercises-full.json"), "utf8"),
  ]);
  const chunks = validateChunks(JSON.parse(chunkText));
  const exercises = validateExercises(JSON.parse(exerciseText));
  console.log(`Validated ${chunks.length} bilingual chunks and ${exercises.length} exercises covering ${MUSCLES.length} muscle groups.`);
  if (dryRun) {
    console.log("Dry run complete: no credentials read, no network requests, no database changes.");
    return;
  }

  try { loadEnvFile(resolve(ROOT, ".env.local")); } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw new Error("Could not parse .env.local");
  }
  const apiKey = process.env.GEMINI_API_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const configuredUrl = process.env.SUPABASE_URL;
  assert(apiKey && apiKey.trim(), "Missing GEMINI_API_KEY in the environment or .env.local");
  assert(serviceKey && serviceKey.trim(), "Missing SUPABASE_SERVICE_ROLE_KEY in the environment or .env.local");
  assert(configuredUrl && configuredUrl.trim(), "Missing SUPABASE_URL in the environment or .env.local");
  let supabaseUrl: URL;
  try { supabaseUrl = new URL(configuredUrl); } catch { throw new Error("SUPABASE_URL must be an absolute project URL"); }
  assert(!supabaseUrl.username && !supabaseUrl.password && !supabaseUrl.search && !supabaseUrl.hash && /^\/$/.test(supabaseUrl.pathname), "SUPABASE_URL must be the project origin without credentials, path, or query");
  assert(supabaseUrl.protocol === "https:" || (supabaseUrl.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(supabaseUrl.hostname)), "SUPABASE_URL must use HTTPS, except for local development");
  const model = process.env.GEMINI_EMBEDDING_MODEL ?? "gemini-embedding-001";
  assert(MODELS.includes(model), `GEMINI_EMBEDDING_MODEL must be one of: ${MODELS.join(", ")}`);

  // Finish every paid embedding request before any database write.
  const vectors = await embedChunks(chunks, model, apiKey);
  const documentRows = chunks.map((chunk, index): JsonRecord => ({
    source_chunk_id: chunk.id,
    title: chunk.title,
    authors_or_org: chunk.authors_or_org,
    year: chunk.year,
    topic: chunk.topic,
    evidence_level: chunk.evidence_level,
    content_en: chunk.content_en,
    content_ar: chunk.content_ar,
    citation_label: chunk.citation_label,
    content: `${chunk.content_en}\n\n${chunk.content_ar}`,
    source: chunk.citation_label,
    source_url: chunk.source_url ?? null,
    embedding: vectors[index],
    embedding_model: model,
    metadata: { ...chunk, embedding_dimensions: DIMENSIONS, embedding_task: "RETRIEVAL_DOCUMENT", embedding_normalized: true },
    updated_at: new Date().toISOString(),
  }));
  const exerciseRows = exercises.map((exercise): JsonRecord => ({
    slug: exercise.slug,
    name_en: exercise.name_en,
    name_ar: exercise.name_ar,
    primary_muscle: exercise.primary_muscle,
    secondary_muscles: exercise.secondary_muscles,
    equipment: exercise.equipment,
    movement_pattern: exercise.movement_pattern,
    difficulty: exercise.difficulty,
    contraindications: exercise.contraindications,
    safe_alternatives: exercise.safe_alternatives,
    cues_ar: exercise.cues_ar,
    bodyweight_multiplier_male: exercise.bodyweight_multiplier_male,
    bodyweight_multiplier_female: exercise.bodyweight_multiplier_female,
    load_unit: exercise.load_unit,
    load_increment_kg: exercise.load_increment_kg,
    rep_unit: exercise.rep_unit,
    // Preserve 0001's offline catalog contract without inventing English form cues.
    target_muscles: [exercise.primary_muscle, ...exercise.secondary_muscles],
    instructions_en: `${exercise.name_en}. Use a controlled, pain-free range of motion; follow the Arabic technique cues. Calibrate any estimated starting load with a light warm-up.`,
    instructions_ar: exercise.cues_ar.join("\n"),
    is_active: true,
  }));
  await upsert("exercises", "slug", exerciseRows, supabaseUrl.origin, serviceKey);
  await upsert("rag_documents", "source_chunk_id", documentRows, supabaseUrl.origin, serviceKey);
  console.log(`Upserted ${exercises.length} exercises and ${chunks.length} documents. Stable conflict keys preserve existing database UUIDs.`);
}

main().catch((error: unknown) => {
  // File and validation errors are local. Network errors above are deliberately redacted.
  console.error(error instanceof Error ? error.message : "Ingestion failed");
  process.exitCode = 1;
});
