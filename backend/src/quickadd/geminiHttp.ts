import { QuickAddUpstreamError } from "./quickAddTypes.js";

export const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";

/** POSTs JSON to Gemini with the key in the `x-goog-api-key` header. Errors carry only the status. */
export async function postGemini(
  fetchImpl: typeof fetch,
  path: string,
  apiKey: string,
  body: unknown,
  signal: AbortSignal
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(`${GEMINI_BASE_URL}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(body),
      signal
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new QuickAddUpstreamError(null, "Gemini request failed before a response");
  }
  if (!response.ok) {
    throw new QuickAddUpstreamError(response.status);
  }
  try {
    return await response.json();
  } catch {
    throw new QuickAddUpstreamError(null, "Gemini response was not JSON");
  }
}
