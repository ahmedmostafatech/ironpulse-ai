import { ApiError } from "./http";

const API_ORIGIN = "https://generativelanguage.googleapis.com/v1beta/models/";

function modelName(value: string | undefined, fallback: string) {
  const model = value ?? fallback;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(model)) {
    throw new ApiError(503, "model_config_invalid", "The AI model is not configured correctly.", undefined, { stage: "model_configuration" });
  }
  return model;
}

async function geminiRequest(model: string, method: "generateContent" | "embedContent", payload: unknown, signal?: AbortSignal) {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const stage = method === "embedContent" ? "query_embedding" : "generation";
  if (!apiKey) throw new ApiError(503, "ai_key_missing", "AI coaching is not configured.", undefined, { stage: "ai_configuration" });
  try {
    const response = await fetch(`${API_ORIGIN}${model}:${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(payload),
      signal: AbortSignal.any([AbortSignal.timeout(40_000), ...(signal ? [signal] : [])]),
      cache: "no-store",
    });
    if (!response.ok) {
      let upstreamStatus: unknown;
      try {
        const body: unknown = await response.json();
        upstreamStatus = isObject(body) && isObject(body.error) ? body.error.status : undefined;
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
      throw new ApiError(response.status === 429 ? 503 : 502, "upstream_error", "The AI service is temporarily unavailable.", undefined,
        { stage, httpStatus: response.status, upstreamStatus });
    }
    return await response.json() as unknown;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    const timedOut = error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name);
    const invalidJson = error instanceof SyntaxError;
    throw new ApiError(timedOut ? 504 : 502,
      timedOut ? "upstream_timeout" : invalidJson ? "invalid_output" : "upstream_network_error",
      timedOut ? "The AI service timed out. Please try again." : "The AI service is temporarily unavailable.", undefined,
      { stage: invalidJson ? `${stage}_response_json` : stage });
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export async function embedQuestion(question: string, signal?: AbortSignal): Promise<number[]> {
  const model = modelName(process.env.GEMINI_EMBEDDING_MODEL, "gemini-embedding-001");
  const data = await geminiRequest(model, "embedContent", {
    model: `models/${model}`,
    content: { parts: [{ text: question }] },
    taskType: "RETRIEVAL_QUERY",
    outputDimensionality: 768,
  }, signal);
  const values = isObject(data) && isObject(data.embedding) ? data.embedding.values : null;
  if (!Array.isArray(values) || values.length !== 768 || values.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
    throw new ApiError(502, "embedding_invalid", "The AI service returned an invalid embedding.", undefined, { stage: "embedding_validation" });
  }
  const norm = Math.sqrt(values.reduce((sum, value: number) => sum + value * value, 0));
  if (!Number.isFinite(norm) || norm === 0) {
    throw new ApiError(502, "embedding_invalid", "The AI service returned an invalid embedding.", undefined, { stage: "embedding_validation" });
  }
  return values.map((value: number) => value / norm);
}

export async function generateJson(systemInstruction: string, input: unknown, responseSchema: unknown, signal?: AbortSignal): Promise<unknown> {
  const model = modelName(process.env.GEMINI_GENERATION_MODEL, "gemini-3.5-flash-lite");
  const data = await geminiRequest(model, "generateContent", {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: [{ role: "user", parts: [{ text: JSON.stringify(input) }] }],
    generationConfig: {
      maxOutputTokens: 12_000,
      responseMimeType: "application/json",
      responseSchema,
    },
  }, signal);
  const candidate = isObject(data) && Array.isArray(data.candidates) ? data.candidates[0] : null;
  const content = isObject(candidate) && isObject(candidate.content) ? candidate.content : null;
  const parts = content && Array.isArray(content.parts) ? content.parts : [];
  if (!isObject(candidate) || candidate.finishReason !== "STOP") {
    throw new ApiError(502, "invalid_output", "The AI service could not produce a complete answer.", undefined, { stage: "output_completion" });
  }
  const text = parts.filter((part) => isObject(part) && !part.thought && typeof part.text === "string")
    .map((part) => (part as { text: string }).text).join("");
  if (!text || text.length > 100_000) {
    throw new ApiError(502, "invalid_output", "The AI service returned an invalid answer.", undefined, { stage: "output_text" });
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError(502, "invalid_output", "The AI service returned an invalid answer.", undefined, { stage: "output_json_parse" });
  }
}
