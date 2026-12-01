import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ShowcaseConfig } from '../config.js';

export type ProviderInfo =
  | { kind: 'anthropic'; model: string; source: string }
  | { kind: 'bedrock'; model: string; region: string | null; profile: string | null; source: string };

/** Only the Bedrock-related keys of Claude Code's `env` settings; nothing else is read. */
function claudeCodeEnv(): Record<string, string> {
  const dir = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude');
  const keys = ['CLAUDE_CODE_USE_BEDROCK', 'AWS_PROFILE', 'AWS_REGION', 'AWS_DEFAULT_REGION', 'ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL'];
  const out: Record<string, string> = {};
  for (const name of ['settings.json', 'settings.local.json']) {
    try {
      const env = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))?.env ?? {};
      for (const k of keys) if (typeof env[k] === 'string') out[k] = env[k];
    } catch {}
  }
  return out;
}

// Mantle takes `anthropic.<model>`; Claude Code settings often hold InvokeModel inference-profile IDs.
export function bedrockModelId(model: string) {
  const bare = model
    .replace(/^(global|us|eu|apac|jp|au|ca)\./, '')
    .replace(/^anthropic\./, '')
    .replace(/-v\d+(:\d+)?$/, '')
    .replace(/-\d{8}$/, '');
  return `anthropic.${bare}`;
}

export function resolveProvider(config: ShowcaseConfig): ProviderInfo {
  const ai = config.ai;
  const explicit = (process.env.SHOWCASE_AI_PROVIDER as ShowcaseConfig['ai']['provider'] | undefined) ?? ai.provider;
  const env = process.env;
  const cc = claudeCodeEnv();

  const bedrock = (source: string, vars: Record<string, string | undefined>): ProviderInfo => {
    const ccModel = vars.ANTHROPIC_DEFAULT_OPUS_MODEL ?? vars.ANTHROPIC_MODEL;
    const model = ai.model !== 'claude-opus-5-5' || !ccModel ? ai.model : ccModel;
    return {
      kind: 'bedrock',
      model: bedrockModelId(model),
      region: ai.awsRegion ?? env.AWS_REGION ?? env.AWS_DEFAULT_REGION ?? vars.AWS_REGION ?? vars.AWS_DEFAULT_REGION ?? null,
      profile: ai.awsProfile ?? env.AWS_PROFILE ?? vars.AWS_PROFILE ?? null,
      source,
    };
  };

  if (explicit === 'anthropic') return { kind: 'anthropic', model: ai.model, source: 'config' };
  if (explicit === 'bedrock') return bedrock('config', { ...cc, ...env });
  if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) return { kind: 'anthropic', model: ai.model, source: 'ANTHROPIC_API_KEY' };
  if (env.CLAUDE_CODE_USE_BEDROCK === '1' || env.AWS_BEARER_TOKEN_BEDROCK) return bedrock('environment', env);
  if (cc.CLAUDE_CODE_USE_BEDROCK === '1') return bedrock('Claude Code settings', cc);
  return { kind: 'anthropic', model: ai.model, source: 'default' };
}

export function describeProvider(p: ProviderInfo) {
  if (p.kind === 'anthropic') return `Claude API (${p.model}) via ${p.source}`;
  return `Amazon Bedrock (${p.model}, ${p.region ?? 'region from AWS config'}${p.profile ? `, profile ${p.profile}` : ''}) via ${p.source}`;
}
