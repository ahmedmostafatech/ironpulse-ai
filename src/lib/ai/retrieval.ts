/** Server use only: never import this module into a Client Component. */
import { z } from "zod";
import { profileSchema, researchChunkSchema, type ResearchChunk } from "./schemas";
import { requiredRoutineEvidenceIds } from "./prompts";

const DIMENSIONS = 768;
const models = ["gemini-embedding-001", "text-embedding-004"] as const;
export interface RagServerConfig {
  geminiApiKey: string;
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  embeddingModel?: typeof models[number];
}
export interface RetrievalOptions {
  count?: number;
  threshold?: number;
  topic?: string;
  /** When supplied, append canonical routine/safety evidence so top-k cannot omit it. */
  profile?: unknown;
}

function checkedConfig(input: RagServerConfig) {
  if (typeof window !== "undefined") throw new Error("RAG retrieval requires a trusted server");
  const model = input.embeddingModel ?? "gemini-embedding-001";
  if (!models.includes(model) || !input.geminiApiKey.trim() || !input.supabaseServiceRoleKey.trim()) {
    throw new Error("Server RAG credentials or embedding model are missing/invalid");
  }
  let url: URL;
  try { url = new URL(input.supabaseUrl); } catch { throw new Error("SUPABASE_URL must be a project origin"); }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
      !(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
    throw new Error("SUPABASE_URL must be an HTTPS project origin (HTTP is allowed for localhost)");
  }
  return { ...input, model, origin: url.origin };
}

async function requestJson(label: string, url: string, init: RequestInit): Promise<unknown> {
  let response: Response;
  try { response = await fetch(url, { ...init, signal: AbortSignal.timeout(30000) }); }
  catch { throw new Error(`${label}: request failed or timed out`); }
  if (!response.ok) throw new Error(`${label}: HTTP ${response.status}`);
  try { return await response.json() as unknown; }
  catch { throw new Error(`${label}: malformed JSON response`); }
}

const rpcRowSchema = z.object({
  source_chunk_id: z.string(),
  title: z.string(), authors_or_org: z.string(), year: z.number(), topic: z.string(),
  evidence_level: z.string(), content_en: z.string(), content_ar: z.string(),
  citation_label: z.string(), source_url: z.string().nullable(), embedding_model: z.string(),
  metadata: z.object({ applies_to: z.array(z.string()) }).passthrough(),
}).passthrough();

function parseRows(raw: unknown, model: string): ResearchChunk[] {
  return z.array(rpcRowSchema).max(30).parse(raw).map((row) => {
    if (row.embedding_model !== model) throw new Error("Retrieval mixed incompatible embedding models");
    return researchChunkSchema.parse({
      ...row.metadata,
      id: row.source_chunk_id,
      title: row.title, authors_or_org: row.authors_or_org, year: row.year, topic: row.topic,
      evidence_level: row.evidence_level, content_en: row.content_en, content_ar: row.content_ar,
      citation_label: row.citation_label, source_url: row.source_url,
    });
  });
}

/** Gemini query and document task types share a model and explicit dimension count. */
export async function retrieveRagDocuments(
  query: string, input: RagServerConfig, options: RetrievalOptions = {},
): Promise<ResearchChunk[]> {
  const config = checkedConfig(input);
  if (!query.trim() || query.length > 4000) throw new Error("Retrieval query must contain 1–4000 characters");
  const count = options.count ?? 6;
  const threshold = options.threshold ?? 0.2;
  if (!Number.isInteger(count) || count < 1 || count > 20 || !Number.isFinite(threshold) || threshold < -1 || threshold > 1) {
    throw new Error("Invalid retrieval count or cosine threshold");
  }
  const requiredIds = options.profile === undefined ? [] : requiredRoutineEvidenceIds(profileSchema.parse(options.profile));
  const embedded = await requestJson("Gemini query embedding",
    `https://generativelanguage.googleapis.com/v1beta/models/${config.model}:embedContent`, {
      method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": config.geminiApiKey },
      body: JSON.stringify({
        model: `models/${config.model}`, content: { parts: [{ text: query }] },
        taskType: "RETRIEVAL_QUERY", outputDimensionality: DIMENSIONS,
      }),
    });
  const vector = z.object({ embedding: z.object({ values: z.array(z.number()).length(DIMENSIONS) }) }).parse(embedded).embedding.values;
  const norm = Math.hypot(...vector);
  if (!Number.isFinite(norm) || norm === 0) throw new Error("Invalid query embedding norm");
  const headers = {
    "content-type": "application/json", apikey: config.supabaseServiceRoleKey,
    authorization: `Bearer ${config.supabaseServiceRoleKey}`,
  };
  const raw = await requestJson("Supabase similarity retrieval", `${config.origin}/rest/v1/rpc/match_rag_documents`, {
    method: "POST", headers,
    body: JSON.stringify({
      query_embedding: vector.map((value) => value / norm), match_count: count,
      match_threshold: threshold, filter_topic: options.topic ?? null, filter_embedding_model: config.model,
    }),
  });
  const documents = new Map(parseRows(raw, config.model).map((d) => [d.id, d]));
  // Select exact canonical IDs in one request: incidental age mentions are insufficient.
  const missingIds = requiredIds.filter((id) => !documents.has(id));
  if (missingIds.length) {
    const params = new URLSearchParams({
      select: "source_chunk_id,title,authors_or_org,year,topic,evidence_level,content_en,content_ar,citation_label,source_url,embedding_model,metadata",
      embedding_model: `eq.${config.model}`, source_chunk_id: `in.(${missingIds.join(",")})`,
      limit: String(missingIds.length),
    });
    const safety = await requestJson("Supabase safety retrieval", `${config.origin}/rest/v1/rag_documents?${params}`, { headers });
    for (const document of parseRows(safety, config.model)) {
      if (!missingIds.includes(document.id)) throw new Error("Safety retrieval returned an unrelated document");
      documents.set(document.id, document);
    }
  }
  const required = new Set(requiredIds);
  return [...documents.values()].sort((a, b) => Number(required.has(b.id)) - Number(required.has(a.id))).slice(0, 30);
}
