import { ApiError } from "./http";

const API_ORIGIN = "https://generativelanguage.googleapis.com/v1beta/models/";

function modelName(value: string | undefined, fallback: string) {
  const model = value ?? fallback;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(model)) {
    throw new ApiError(503, "service_unavailable", "The AI model is not configured correctly.");
  }
  return model;
}

async function geminiRequest(model: string, method: "generateContent" | "embedContent", payload: unknown) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new ApiError(503, "service_unavailable", "AI coaching is not configured.");
  let response: Response;
  try {
    response = await fetch(`${API_ORIGIN}${model}:${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(40_000),
      cache: "no-store",
    });
  } catch (error) {
    const timedOut = error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name);
    throw new ApiError(timedOut ? 504 : 502, timedOut ? "ai_timeout" : "ai_unavailable",
      timedOut ? "The AI service timed out. Please try again." : "The AI service is temporarily unavailable.");
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new ApiError(response.status === 429 ? 503 : 502, "ai_unavailable", "The AI service is temporarily unavailable.");
  }
  try {
    return await response.json() as unknown;
  } catch {
    throw new ApiError(502, "invalid_ai_response", "The AI service returned an invalid response.");
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export async function embedQuestion(question: string): Promise<number[]> {
  const model = modelName(process.env.GEMINI_EMBEDDING_MODEL, "gemini-embedding-001");
  const data = await geminiRequest(model, "embedContent", {
    model: `models/${model}`,
    content: { parts: [{ text: question }] },
    taskType: "RETRIEVAL_QUERY",
    outputDimensionality: 768,
  });
  const values = isObject(data) && isObject(data.embedding) ? data.embedding.values : null;
  if (!Array.isArray(values) || values.length !== 768 || values.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
    throw new ApiError(502, "invalid_ai_response", "The AI service returned an invalid embedding.");
  }
  const norm = Math.sqrt(values.reduce((sum, value: number) => sum + value * value, 0));
  if (!Number.isFinite(norm) || norm === 0) {
    throw new ApiError(502, "invalid_ai_response", "The AI service returned an invalid embedding.");
  }
  return values.map((value: number) => value / norm);
}

export async function generateJson(systemInstruction: string, input: unknown, responseSchema: unknown): Promise<unknown> {
  const model = modelName(process.env.GEMINI_GENERATION_MODEL, "gemini-2.5-flash");
  const data = await geminiRequest(model, "generateContent", {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: [{ role: "user", parts: [{ text: JSON.stringify(input) }] }],
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 12_000,
      responseMimeType: "application/json",
      responseSchema,
    },
  });
  const candidate = isObject(data) && Array.isArray(data.candidates) ? data.candidates[0] : null;
  const content = isObject(candidate) && isObject(candidate.content) ? candidate.content : null;
  const parts = content && Array.isArray(content.parts) ? content.parts : [];
  if (!isObject(candidate) || candidate.finishReason !== "STOP") {
    throw new ApiError(502, "invalid_ai_response", "The AI service could not produce a complete answer.");
  }
  const text = parts.filter((part) => isObject(part) && !part.thought && typeof part.text === "string")
    .map((part) => (part as { text: string }).text).join("");
  if (!text || text.length > 100_000) {
    throw new ApiError(502, "invalid_ai_response", "The AI service returned an invalid answer.");
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError(502, "invalid_ai_response", "The AI service returned an invalid answer.");
  }
}
