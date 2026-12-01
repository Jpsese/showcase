import Anthropic, { betaRefusalFallbackMiddleware } from '@anthropic-ai/sdk';
import { AnthropicBedrockMantle } from '@anthropic-ai/bedrock-sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { z } from 'zod';
import type { ProviderInfo } from './provider.js';

export class AIUnavailableError extends Error {}

const clients = new Map<string, Anthropic | AnthropicBedrockMantle>();

function getClient(p: ProviderInfo) {
  const key = JSON.stringify(p);
  let client = clients.get(key);
  if (client) return client;
  try {
    client =
      p.kind === 'bedrock'
        ? new AnthropicBedrockMantle({
            awsRegion: p.region ?? undefined,
            awsProfile: p.profile ?? undefined,
            maxRetries: 3,
            middleware: [betaRefusalFallbackMiddleware([{ model: 'anthropic.claude-opus-4-8' }])],
          })
        : new Anthropic({ maxRetries: 3 });
  } catch (e) {
    throw new AIUnavailableError(credentialHint(p, (e as Error).message));
  }
  clients.set(key, client);
  return client;
}

function credentialHint(p: ProviderInfo, detail: string) {
  if (p.kind === 'bedrock') {
    if (/sso|token.*expired|expired.*token|refresh/i.test(detail))
      return `Your AWS SSO session has expired. Run: aws sso login${p.profile ? ` --profile ${p.profile}` : ''}`;
    return `Could not get AWS credentials for Bedrock${p.profile ? ` (profile ${p.profile})` : ''}: ${detail}`;
  }
  return 'Claude credentials not found. Set ANTHROPIC_API_KEY, or use Bedrock with "ai": { "provider": "bedrock" } in .showcase/config.json.';
}

export interface GenerateOptions<T extends z.ZodType> {
  provider: ProviderInfo;
  system: string;
  prompt: string;
  schema: T;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}

export async function generateStructured<T extends z.ZodType>(opts: GenerateOptions<T>): Promise<z.infer<T>> {
  const p = opts.provider;
  const client = getClient(p);
  const base = {
    model: p.model,
    max_tokens: 16000,
    thinking: { type: 'adaptive' as const },
    output_config: { effort: opts.effort ?? 'high', format: betaZodOutputFormat(opts.schema) },
    system: opts.system,
    messages: [{ role: 'user' as const, content: opts.prompt }],
  };
  let response;
  try {
    response =
      p.kind === 'bedrock'
        ? await (client as AnthropicBedrockMantle).beta.messages.parse(base)
        : await (client as Anthropic).beta.messages.parse({ ...base, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) throw new AIUnavailableError(credentialHint(p, error.message));
    if (error instanceof Anthropic.PermissionDeniedError) throw new AIUnavailableError(`Permission denied for ${p.model}: ${error.message}`);
    if (error instanceof Anthropic.NotFoundError) throw new AIUnavailableError(`Model ${p.model} is not available: ${error.message}`);
    if (error instanceof Anthropic.RateLimitError) throw new Error('Claude rate limit reached. Try again in a minute.');
    if (error instanceof Anthropic.APIConnectionError) throw new AIUnavailableError(`Could not reach Claude: ${error.message}`);
    if (error instanceof Anthropic.APIError) throw new Error(`Claude API error ${error.status}: ${error.message}`);
    if (error instanceof Error && /authentication|api key|apiKey|credential|sso|token/i.test(error.message)) throw new AIUnavailableError(credentialHint(p, error.message));
    throw error;
  }
  if (response.stop_reason === 'refusal') throw new Error('Claude declined this request.');
  if (response.stop_reason === 'max_tokens') throw new Error('Claude response was cut off (max_tokens).');
  if (response.parsed_output == null) throw new Error('Claude returned output that did not match the expected schema.');
  return response.parsed_output as z.infer<T>;
}
