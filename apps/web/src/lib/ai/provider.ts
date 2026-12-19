/**
 * Provider-independent AI transport for the Research Analyst.
 *
 * Server-only. Reads configuration from environment variables; the API key is
 * never returned to the browser, logged, or stored in the database.
 *
 * Supported AI_PROVIDER values:
 * - openai      (default base https://api.openai.com/v1)
 * - openrouter  (default base https://api.openrouter.ai/api/v1)
 * - anthropic   (default base https://api.anthropic.com)
 * - custom      (OpenAI-compatible endpoint; AI_BASE_URL is required)
 */

export type AiProviderId = "openai" | "openrouter" | "anthropic" | "custom";
type TransportStyle = "openai" | "anthropic";

export interface AiConfig {
  configured: boolean;
  provider: AiProviderId | null;
  providerLabel: string | null;
  model: string | null;
  baseUrl: string | null;
  style: TransportStyle | null;
  apiKey: string | null;
  missing: string[];
  issue: string | null;
}

export interface PublicAiConfig {
  configured: boolean;
  provider: AiProviderId | null;
  provider_label: string | null;
  model: string | null;
  base_url_set: boolean;
  missing: string[];
  issue: string | null;
  not_configured_code: "ai_not_configured" | null;
}

const PROVIDER_DEFS: Record<AiProviderId, { label: string; baseUrl: string | null; style: TransportStyle }> = {
  openai: { label: "OpenAI", baseUrl: "https://api.openai.com/v1", style: "openai" },
  openrouter: { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", style: "openai" },
  anthropic: { label: "Anthropic", baseUrl: "https://api.anthropic.com", style: "anthropic" },
  custom: { label: "Custom OpenAI-compatible endpoint", baseUrl: null, style: "openai" },
};

const AI_TIMEOUT_MS = 45_000;

export function getAiConfig(): AiConfig {
  const rawProvider = (process.env.AI_PROVIDER ?? "").trim().toLowerCase();
  const model = (process.env.AI_MODEL ?? "").trim() || null;
  const apiKey = (process.env.AI_API_KEY ?? "").trim() || null;
  const envBase = (process.env.AI_BASE_URL ?? "").trim() || null;

  const missing: string[] = [];
  let issue: string | null = null;

  if (!rawProvider) missing.push("AI_PROVIDER");
  if (!apiKey) missing.push("AI_API_KEY");
  if (!model) missing.push("AI_MODEL");

  const known = Object.prototype.hasOwnProperty.call(PROVIDER_DEFS, rawProvider);
  if (rawProvider && !known) {
    issue = `Unsupported AI_PROVIDER "${rawProvider}". Use openai, openrouter, anthropic or custom.`;
  }

  let provider: AiProviderId | null = known ? (rawProvider as AiProviderId) : null;
  let baseUrl: string | null = null;
  if (provider) {
    const def = PROVIDER_DEFS[provider];
    baseUrl = provider === "custom" ? envBase : envBase ?? def.baseUrl;
    if (!baseUrl) {
      missing.push("AI_BASE_URL");
      issue = issue ?? "AI_PROVIDER=custom requires AI_BASE_URL (for example https://your-provider.example/v1).";
    }
  }

  if (!known) provider = null;

  const configured = Boolean(provider && model && apiKey && baseUrl && !issue && missing.length === 0);
  return {
    configured,
    provider,
    providerLabel: provider ? PROVIDER_DEFS[provider].label : null,
    model,
    baseUrl,
    style: provider ? PROVIDER_DEFS[provider].style : null,
    apiKey,
    missing: Array.from(new Set(missing)),
    issue,
  };
}

export function publicAiConfig(config: AiConfig): PublicAiConfig {
  return {
    configured: config.configured,
    provider: config.provider,
    provider_label: config.providerLabel,
    model: config.configured ? config.model : null,
    base_url_set: Boolean(config.baseUrl),
    missing: config.missing,
    issue: config.issue,
    not_configured_code: config.configured ? null : "ai_not_configured",
  };
}

export type AiCallResult =
  | { ok: true; text: string; model: string; provider: string }
  | { ok: false; error: "ai_not_configured" | "ai_request_failed" | "ai_timeout" | "ai_empty_response"; message: string };

function openAiEndpoint(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  if (base.endsWith("/chat/completions")) return base;
  return `${base}/chat/completions`;
}

function anthropicEndpoint(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  if (base.endsWith("/v1/messages")) return base;
  if (base.endsWith("/v1")) return `${base}/messages`;
  return `${base}/v1/messages`;
}

function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part) return String((part as { text: unknown }).text ?? "");
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/**
 * Send one system+user request to the configured provider. Returns a typed
 * failure instead of throwing so callers can report truthful state.
 */
export async function generateAiText(input: { system: string; user: string }): Promise<AiCallResult> {
  const config = getAiConfig();
  if (!config.configured || !config.provider || !config.model || !config.baseUrl || !config.apiKey || !config.style) {
    const missing = config.missing.length > 0 ? ` Missing: ${config.missing.join(", ")}.` : "";
    const issue = config.issue ? ` ${config.issue}` : "";
    return {
      ok: false,
      error: "ai_not_configured",
      message: `AI provider is not configured.${missing}${issue} No analysis was generated.`,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
  try {
    let url: string;
    let headers: Record<string, string>;
    let body: Record<string, unknown>;

    if (config.style === "anthropic") {
      url = anthropicEndpoint(config.baseUrl);
      headers = {
        "Content-Type": "application/json",
        "x-api-key": config.apiKey,
        "anthropic-version": "2023-06-01",
      };
      body = {
        model: config.model,
        max_tokens: 1600,
        temperature: 0.2,
        system: input.system,
        messages: [{ role: "user", content: input.user }],
      };
    } else {
      url = openAiEndpoint(config.baseUrl);
      headers = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
        ...(config.provider === "openrouter"
          ? { "HTTP-Referer": process.env.APP_ORIGIN ?? "https://mag3lab.local", "X-Title": "Mag3Lab Research Analyst" }
          : {}),
      };
      body = {
        model: config.model,
        temperature: 0.2,
        max_tokens: 1600,
        messages: [
          { role: "system", content: input.system },
          { role: "user", content: input.user },
        ],
      };
    }

    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
      cache: "no-store",
    });
    const raw = await response.text();

    if (!response.ok) {
      console.error("AI provider request failed", { provider: config.provider, status: response.status });
      return {
        ok: false,
        error: "ai_request_failed",
        message: `The AI provider returned HTTP ${response.status}. Check AI_MODEL, AI_API_KEY and the provider endpoint. No analysis was generated.`,
      };
    }

    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return { ok: false, error: "ai_request_failed", message: "The AI provider returned a response that was not JSON. No analysis was generated." };
    }

    let text = "";
    if (config.style === "anthropic") {
      const content = (data as { content?: unknown }).content;
      text = Array.isArray(content)
        ? content
            .filter((part): part is { type?: string; text?: string } => Boolean(part) && typeof part === "object")
            .filter((part) => part.type === "text")
            .map((part) => part.text ?? "")
            .join("\n")
        : "";
    } else {
      const choices = (data as { choices?: Array<{ message?: { content?: unknown } }> }).choices;
      text = contentToText(choices?.[0]?.message?.content);
    }

    text = text.trim();
    if (!text) {
      return { ok: false, error: "ai_empty_response", message: "The AI provider returned an empty response. Try again or check AI_MODEL." };
    }
    return { ok: true, text: text.slice(0, 16_000), model: config.model, provider: config.provider };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return { ok: false, error: "ai_timeout", message: "The AI provider did not respond in time. No analysis was generated." };
    }
    console.error("AI provider request error", error instanceof Error ? error.message : "unknown");
    return { ok: false, error: "ai_request_failed", message: "Could not reach the AI provider. Check the server network and AI_BASE_URL. No analysis was generated." };
  } finally {
    clearTimeout(timer);
  }
}
