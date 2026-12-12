import type { createAdminClient } from "@/lib/supabase/server-ai";
import { ApiError } from "./http";
import { ragDocuments, type RagDocument } from "./schemas";

export function parseDocuments(data: unknown): RagDocument[] {
  const parsed = ragDocuments.safeParse(data);
  if (!parsed.success) throw new ApiError(502, "invalid_knowledge_data", "The knowledge library could not be read.");
  return parsed.data.map((document) => ({ ...document, content: document.content.slice(0, 6_000) }));
}

export async function retrieveDocuments(admin: ReturnType<typeof createAdminClient>, embedding: number[]) {
  const { data, error } = await admin.rpc("match_rag_documents", {
    query_embedding: embedding,
    match_threshold: 0.45,
    match_count: 6,
    filter_topic: null,
    filter_embedding_model: process.env.GEMINI_EMBEDDING_MODEL ?? "gemini-embedding-001",
  });
  if (error) throw new ApiError(503, "knowledge_unavailable", "The knowledge library is temporarily unavailable.");
  return parseDocuments(data);
}

export function citationsFor(sourceIds: string[], documents: RagDocument[]) {
  const ids = new Set(sourceIds);
  if (ids.size !== sourceIds.length || sourceIds.some((id) => !documents.some((document) => document.id === id))) {
    throw new ApiError(502, "ungrounded_ai_response", "The AI response could not be verified against its sources.");
  }
  return sourceIds.map((id) => {
    const document = documents.find((entry) => entry.id === id)!;
    let sourceUrl: string | null = null;
    try {
      const url = new URL(document.source_url ?? "");
      if (["https:", "http:"].includes(url.protocol)) sourceUrl = url.toString();
    } catch {
      // Invalid or non-web source URLs are never exposed as links.
    }
    return {
      document_id: document.id,
      title: document.title,
      source: document.source,
      source_url: sourceUrl,
    };
  });
}
