import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '../..');

export const PRIMARY_ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'chess.m.m.mind@gmail.com')
  .trim()
  .toLowerCase();
export const PRIMARY_ADMIN_NAME = (process.env.ADMIN_NAME || 'Марина').trim() || 'Марина';

export function getAdminLoginSecret(): string {
  const secret = process.env.ADMIN_LOGIN_SECRET?.trim() || '';
  return secret.length >= 32 ? secret : '';
}

// Ephemeral secure fallback if JWT_SECRET is not provided in env
const EPHEMERAL_JWT_SECRET = crypto.randomBytes(32).toString('hex');

export function getJwtSecret(): string {
  const envSecret = process.env.JWT_SECRET?.trim();
  return envSecret && envSecret.length >= 16 ? envSecret : EPHEMERAL_JWT_SECRET;
}

export function getGoogleOAuthConfig() {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim() || '';
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() || '';
  const appUrl = (process.env.APP_URL?.trim() || '').replace(/\/+$/, '');
  return {
    clientId,
    clientSecret,
    appUrl: appUrl && appUrl !== 'MY_APP_URL' ? appUrl : '',
    configured: Boolean(clientId && clientSecret),
  };
}

export function getGeminiApiKey(): string {
  const raw = process.env.GEMINI_API_KEY?.trim() || '';
  return raw && raw !== 'MY_GEMINI_API_KEY' ? raw : '';
}

export const AI_CONFIG = {
  primaryProvider: (process.env.AI_PROVIDER || 'gemini').trim().toLowerCase(),
  fallbackEnabled: (process.env.AI_FALLBACK_ENABLED || 'true').trim().toLowerCase() !== 'false',
  fallbackOrder: (process.env.AI_FALLBACK_ORDER || 'gemini')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  geminiModel: (process.env.GEMINI_MODEL || '').trim() || 'gemini-4-hydrogen',
  geminiFallbackModel: (process.env.GEMINI_FALLBACK_MODEL || '').trim() || 'gemini-3.1-flash-lite',
  geminiVoiceModel: (process.env.GEMINI_VOICE_MODEL || '').trim() || 'gemini-3.8-live',
  geminiSttModel:
    (process.env.GEMINI_STT_MODEL || process.env.WHISPER_MODEL || '').trim() ||
    'gemini-3.5-transcribe',
  geminiTtsModel: (process.env.GEMINI_TTS_MODEL || '').trim() || 'gemini-3.8-flash-lite-tts',
  openaiApiKey: (process.env.OPENAI_API_KEY || '').trim(),
  openaiModel: (process.env.OPENAI_MODEL || '').trim(),
  anthropicApiKey: (process.env.ANTHROPIC_API_KEY || '').trim(),
  anthropicModel: (process.env.ANTHROPIC_MODEL || '').trim(),
  timeoutMs: Number(process.env.AI_REQUEST_TIMEOUT_MS) || 8000,
  maxRetries: Number(process.env.AI_MAX_RETRIES) || 2,
  dailyRequestLimit: Number(process.env.AI_DAILY_REQUEST_LIMIT) || 200,
  dailyMaxCostUsd: Number(process.env.AI_DAILY_MAX_COST_USD) || 5.0,
  modelTokenLimit: Number(process.env.AI_MODEL_TOKEN_LIMIT) || 25000,
};