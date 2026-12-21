import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText, type LanguageModel } from "ai";
import * as z from "zod/v4";
import { AGENT_ACTIONS, CUISINES, DIETS } from "@twiggy/contracts";
import type { AppConfig } from "../config.js";
import { TwiggyError } from "../safety/errors.js";
import { INTENT_EXTRACTION_SYSTEM_PROMPT, RESPONSE_SYSTEM_PROMPT } from "./prompts.js";

export const extractedIntentSchema = z.object({
  action: z.enum(AGENT_ACTIONS),
  query: z.string().nullable().optional(),
  restaurant_name: z.string().nullable().optional(),
  cuisine: z.enum(CUISINES).nullable().optional(),
  diet: z.enum(DIETS).nullable().optional(),
  exclude_allergens: z.array(z.string()).default([]),
  quantity: z.number().int().min(1).max(50).nullable().optional(),
  max_total: z.number().positive().max(100_000).nullable().optional(),
  max_total_exclusive: z.boolean().default(false),
  max_eta_minutes: z.number().int().min(1).max(240).nullable().optional(),
  min_spice: z.number().int().min(0).max(5).nullable().optional(),
  max_spice: z.number().int().min(0).max(5).nullable().optional(),
  is_specific_dish_request: z.boolean().default(false),
  is_ambiguous: z.boolean().default(false),
  clarifying_question: z.string().nullable().optional(),
  attempts_profile_override: z.boolean().default(false),
  use_usual: z.boolean().default(false),
  order_id: z.string().nullable().optional()
});

export type ExtractedIntent = z.infer<typeof extractedIntentSchema>;

export interface LlmUsageStats {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
}

export function isLlmConfigured(config: AppConfig): boolean {
  return (
    config.llmProvider !== "none" &&
    config.llmApiKey.trim().length > 0 &&
    config.llmModel.trim().length > 0
  );
}

function getModel(config: AppConfig): LanguageModel {
  if (!isLlmConfigured(config)) {
    throw new TwiggyError({
      code: "LLM_NOT_CONFIGURED",
      message:
        "Genie chat requires a configured LLM provider. Set LLM_PROVIDER, LLM_MODEL, and LLM_API_KEY in your server environment."
    });
  }

  if (config.llmProvider === "gemini") {
    const google = createGoogleGenerativeAI({ apiKey: config.llmApiKey });
    return google(config.llmModel);
  }

  const baseURL =
    config.llmBaseUrl.trim() ||
    (config.llmProvider === "groq"
      ? "https://api.groq.com/openai/v1"
      : config.llmProvider === "openrouter"
        ? "https://openrouter.ai/api/v1"
        : "https://api.openai.com/v1");

  const provider = createOpenAICompatible({
    name: config.llmProvider,
    baseURL,
    apiKey: config.llmApiKey
  });
  return provider.chatModel(config.llmModel);
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const unfenced = trimmed
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = unfenced.indexOf("{");
  const end = unfenced.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("No JSON object found in model output");
  }
  return JSON.parse(unfenced.slice(start, end + 1));
}

function normalizeUsage(
  u: { inputTokens?: number; outputTokens?: number; totalTokens?: number } | undefined
): LlmUsageStats {
  const input = u?.inputTokens ?? 0;
  const output = u?.outputTokens ?? 0;
  return {
    input_tokens: input,
    output_tokens: output,
    total_tokens: u?.totalTokens ?? input + output
  };
}

export async function extractUserIntent(
  config: AppConfig,
  context: {
    profileDiet: string;
    profileAllergens: string[];
    city: string;
    budgetRupees: number;
    cartItemCount: number;
    cartItemsSummary: string[];
    conversationState: string;
    pendingClarification: string | null;
    recentTurns: Array<{ role: string; text: string }>;
  },
  userText: string
): Promise<{ intent: ExtractedIntent; usage: LlmUsageStats }> {
  const model = getModel(config);
  const prompt = JSON.stringify(
    {
      context,
      user_message: userText
    },
    null,
    2
  );

  let lastErr: unknown;
  let totalUsage: LlmUsageStats = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await generateText({
        model,
        system: INTENT_EXTRACTION_SYSTEM_PROMPT,
        prompt:
          attempt === 0
            ? prompt
            : `${prompt}\n\nPrevious output was invalid JSON/schema. Return ONLY a valid JSON object matching the required keys.`,
        temperature: 0,
        abortSignal: AbortSignal.timeout(20_000)
      });
      const u = normalizeUsage(res.usage);
      totalUsage = {
        input_tokens: totalUsage.input_tokens + u.input_tokens,
        output_tokens: totalUsage.output_tokens + u.output_tokens,
        total_tokens: totalUsage.total_tokens + u.total_tokens
      };
      const parsed = extractJsonObject(res.text);
      const intent = extractedIntentSchema.parse(parsed);
      return { intent, usage: totalUsage };
    } catch (err) {
      lastErr = err;
    }
  }

  throw new TwiggyError({
    code: "TEMPORARY_FAILURE",
    message: `Could not parse structured intent from LLM provider: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`
  });
}

export async function phraseGroundedResponse(
  config: AppConfig,
  userText: string,
  facts: Record<string, unknown>,
  fallbackText: string
): Promise<{ text: string; usage: LlmUsageStats }> {
  if (!isLlmConfigured(config)) {
    return { text: fallbackText, usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } };
  }
  try {
    const model = getModel(config);
    const res = await generateText({
      model,
      system: RESPONSE_SYSTEM_PROMPT,
      prompt: JSON.stringify({ user_message: userText, authoritative_facts: facts }, null, 2),
      temperature: 0.2,
      abortSignal: AbortSignal.timeout(15_000)
    });
    const text = res.text.trim();
    return {
      text: text || fallbackText,
      usage: normalizeUsage(res.usage)
    };
  } catch {
    return { text: fallbackText, usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } };
  }
}
