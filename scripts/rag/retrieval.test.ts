import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import corpus from "../../src/data/research-corpus/chunks.json";
import { retrieveRagDocuments, type RagServerConfig } from "../../src/lib/ai/retrieval";

const originalFetch = globalThis.fetch;
const config: RagServerConfig = {
  geminiApiKey: "fixture-gemini-secret",
  supabaseUrl: "https://fixture.supabase.co",
  supabaseServiceRoleKey: "fixture-service-role-secret",
};
const model = "gemini-embedding-001";
const youth = {
  age: 15, height_cm: 165, weight_kg: 60, sex_for_load_estimate: "unspecified",
  goal: "general_fitness", days_per_week: 2, experience: "beginner", family_role: "youth",
  injuries: [], conditions: [], red_flags: [], language: "en",
};
const baselineIds = [
  "hypertrophy-weekly-volume", "effort-rir-rpe-and-failure", "hypertrophy-rest-intervals",
  "starting-load-estimation-policy", "starting-load-calibration-and-units", "progression-double-progression",
];
const youthIds = ["youth-technique-and-supervision", "youth-no-max-testing-policy"];

afterEach(() => { globalThis.fetch = originalFetch; });

function row(id: string, embeddingModel = model) {
  const chunk = corpus.find((document) => document.id === id);
  assert.ok(chunk, `Missing corpus fixture: ${id}`);
  return {
    ...chunk,
    id: "10000000-0000-0000-0000-000000000001",
    source_chunk_id: chunk.id,
    source_url: chunk.source_url ?? null,
    embedding_model: embeddingModel,
    metadata: { ...chunk },
    similarity: 0.8,
  };
}

function body(init?: RequestInit): Record<string, unknown> {
  assert.ok(init);
  assert.equal(typeof init?.body, "string");
  return JSON.parse(init.body as string) as Record<string, unknown>;
}

function embedding(values = Array<number>(768).fill(0.25)) {
  return Response.json({ embedding: { values } });
}

test("retrieval embeds queries at 768 dimensions and sends normalized vectors with the same model", async () => {
  const requests: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    requests.push(url);
    if (url.includes(":embedContent")) {
      assert.equal(url, `https://generativelanguage.googleapis.com/v1beta/models/${model}:embedContent`);
      assert.equal(init?.method, "POST");
      assert.equal(new Headers(init.headers).get("x-goog-api-key"), config.geminiApiKey);
      assert.deepEqual(body(init), {
        model: `models/${model}`, content: { parts: [{ text: "How many weekly sets?" }] },
        taskType: "RETRIEVAL_QUERY", outputDimensionality: 768,
      });
      return embedding(Array.from({ length: 768 }, (_, index) => index === 0 ? 3 : index === 1 ? 4 : 0));
    }
    assert.equal(url, `${config.supabaseUrl}/rest/v1/rpc/match_rag_documents`);
    assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${config.supabaseServiceRoleKey}`);
    const params = body(init);
    const vector = params.query_embedding as number[];
    assert.equal(vector.length, 768);
    assert.equal(vector[0], 0.6);
    assert.equal(vector[1], 0.8);
    assert.equal(Math.hypot(...vector), 1);
    assert.equal(params.filter_embedding_model, model);
    assert.equal(params.filter_topic, "hypertrophy_volume");
    assert.equal(params.match_count, 4);
    assert.equal(params.match_threshold, 0.35);
    return Response.json([row("hypertrophy-weekly-volume")]);
  };
  const documents = await retrieveRagDocuments("How many weekly sets?", config, { count: 4, threshold: 0.35, topic: "hypertrophy_volume" });
  assert.equal(requests.length, 2);
  assert.equal(documents.length, 1);
  assert.equal(documents[0].id, "hypertrophy-weekly-volume");
});

test("database UUIDs never replace citation IDs and local policy chunks retain nullable URLs", async () => {
  globalThis.fetch = async (input) => String(input).includes(":embedContent")
    ? embedding()
    : Response.json([row("starting-load-estimation-policy")]);
  const [document] = await retrieveRagDocuments("Estimate a starting load", config);
  assert.equal(document.id, "starting-load-estimation-policy");
  assert.equal(document.source_url, null);
  const chunk = corpus.find((item) => item.id === document.id);
  assert.equal(document.citation_label, chunk?.citation_label);
  assert.deepEqual(document.applies_to, chunk?.applies_to);
});

test("a youth-tagged effort passage cannot replace the two canonical youth safeguards", async () => {
  const fetchedIds: string[] = [];
  const incidental = row("effort-rir-rpe-and-failure");
  // A search result can mention youth without containing its actual supervision policy.
  incidental.metadata.applies_to = [...new Set([...incidental.metadata.applies_to, "youth"])];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith(":embedContent")) return embedding();
    if (url.pathname.endsWith("/rpc/match_rag_documents")) return Response.json([incidental]);
    assert.equal(url.pathname, "/rest/v1/rag_documents");
    assert.equal(url.searchParams.get("embedding_model"), `eq.${model}`);
    const filter = url.searchParams.get("source_chunk_id");
    assert.ok(filter);
    const ids = filter.startsWith("eq.") ? [filter.slice(3)] : filter.startsWith("in.(") && filter.endsWith(")") ? filter.slice(4, -1).split(",") : [];
    assert.ok(ids.length > 0, "Safety backfill must use exact canonical IDs");
    fetchedIds.push(...ids);
    return Response.json(ids.map((id) => row(id)));
  };
  const documents = await retrieveRagDocuments("Make me a routine", config, { profile: youth });
  assert.deepEqual(new Set(documents.map((document) => document.id)), new Set([...baselineIds, ...youthIds]));
  assert.deepEqual(new Set(fetchedIds), new Set([...baselineIds.filter((id) => id !== incidental.source_chunk_id), ...youthIds]));
  assert.equal(documents.length, 8);
  assert.equal(new Set(documents.map((document) => document.id)).size, documents.length);
});

test("retrieval rejects a row embedded in a different model even when the RPC returns it", async () => {
  globalThis.fetch = async (input) => String(input).includes(":embedContent")
    ? embedding()
    : Response.json([row("hypertrophy-weekly-volume", "text-embedding-004")]);
  await assert.rejects(retrieveRagDocuments("Weekly volume?", config), /incompatible embedding models/);
});

test("a safety lookup cannot satisfy a canonical ID with an unrelated returned document", async () => {
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes(":embedContent")) return embedding();
    if (url.includes("/rpc/")) return Response.json([]);
    return Response.json([row("hypertrophy-mechanical-tension")]);
  };
  await assert.rejects(retrieveRagDocuments("Youth plan", config, { profile: youth }), /unrelated document/);
});

test("incorrect embedding dimensions fail before querying Supabase", async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return embedding([0.1, 0.2]); };
  await assert.rejects(retrieveRagDocuments("Weekly volume?", config));
  assert.equal(calls, 1);
});

test("a zero embedding fails instead of sending an invalid cosine query", async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return embedding(Array<number>(768).fill(0)); };
  await assert.rejects(retrieveRagDocuments("Weekly volume?", config), /Invalid query embedding norm/);
  assert.equal(calls, 1);
});

test("provider errors omit response bodies, request URLs and credential values", async () => {
  globalThis.fetch = async () => new Response(`Provider echoed ${config.geminiApiKey} ${config.supabaseServiceRoleKey}`, { status: 403 });
  await assert.rejects(retrieveRagDocuments("Weekly volume?", config), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, "Gemini query embedding: HTTP 403");
    assert.ok(!error.message.includes(config.geminiApiKey));
    assert.ok(!error.message.includes(config.supabaseServiceRoleKey));
    assert.ok(!error.message.includes("https://"));
    return true;
  });
});

test("transport errors discard provider exception details that could include credentials", async () => {
  globalThis.fetch = async () => { throw new Error(`https://provider.invalid/?key=${config.geminiApiKey}`); };
  await assert.rejects(retrieveRagDocuments("Weekly volume?", config), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, "Gemini query embedding: request failed or timed out");
    assert.ok(!error.message.includes(config.geminiApiKey));
    return true;
  });
});

test("browser execution fails before using server credentials or making requests", async () => {
  const existing = Object.getOwnPropertyDescriptor(globalThis, "window");
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error("Unexpected network request"); };
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  try {
    await assert.rejects(retrieveRagDocuments("Weekly volume?", config), /requires a trusted server/);
    assert.equal(calls, 0);
  } finally {
    if (existing) Object.defineProperty(globalThis, "window", existing);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
