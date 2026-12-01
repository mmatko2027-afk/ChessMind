import crypto from 'node:crypto';
import type { Response } from 'express';
import { AI_CONFIG } from '../config/settings.ts';
import type { TelemetryComponent, TelemetryLevel, TelemetryLogEntry } from '../types.ts';

const MAX_LOGS = 350;
const telemetryLogs: TelemetryLogEntry[] = [];
const sseClients = new Set<Response>();
export const startedAt = Date.now();

export const PRIMARY_TEXT_MODEL = AI_CONFIG.geminiModel;
export const FALLBACK_TEXT_MODEL = AI_CONFIG.geminiFallbackModel;

export const aiUsage = {
  usage_date: new Date().toISOString().slice(0, 10),
  request_count: 0,
  total_cost: 0,
  input_tokens: 0,
  output_tokens: 0,
  daily_ai_request_limit: AI_CONFIG.dailyRequestLimit,
  daily_ai_budget: AI_CONFIG.dailyMaxCostUsd,
  total_latency_ms: 0,
  total_http_requests: 0,
  error_count: 0,
  primary_model: PRIMARY_TEXT_MODEL,
  fallback_model: FALLBACK_TEXT_MODEL,
  active_model: PRIMARY_TEXT_MODEL,
  model_token_limit: AI_CONFIG.modelTokenLimit,
  fallback_triggered_count: 0,
  by_model: {} as Record<
    string,
    { requests: number; input_tokens: number; output_tokens: number; cost: number }
  >,
};

export function recordModelUsage(
  model: string,
  inputTokens: number,
  outputTokens: number,
  cost: number,
) {
  if (!aiUsage.by_model[model]) {
    aiUsage.by_model[model] = { requests: 0, input_tokens: 0, output_tokens: 0, cost: 0 };
  }
  aiUsage.by_model[model].requests += 1;
  aiUsage.by_model[model].input_tokens += inputTokens;
  aiUsage.by_model[model].output_tokens += outputTokens;
  aiUsage.by_model[model].cost = Number((aiUsage.by_model[model].cost + cost).toFixed(6));
}

function formatPythonAsctime(date: Date): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  const yyyy = date.getFullYear();
  const mm = pad(date.getMonth() + 1);
  const dd = pad(date.getDate());
  const hh = pad(date.getHours());
  const min = pad(date.getMinutes());
  const ss = pad(date.getSeconds());
  const ms = pad(date.getMilliseconds(), 3);
  return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss},${ms}`;
}

export function emitTelemetry(
  level: TelemetryLevel,
  message: string,
  requestId = '-',
  meta?: {
    component?: TelemetryComponent;
    method?: string;
    path?: string;
    status_code?: number;
    duration_ms?: number;
  },
): TelemetryLogEntry {
  const now = new Date();
  const timestamp = formatPythonAsctime(now);
  const reqId = requestId || '-';
  const formatted = `${timestamp} | ${level} | request_id=${reqId} | ${message}`;

  const entry: TelemetryLogEntry = {
    id: crypto.randomUUID(),
    timestamp,
    level,
    request_id: reqId,
    message,
    formatted,
    component: meta?.component ?? 'api',
    method: meta?.method,
    path: meta?.path,
    status_code: meta?.status_code,
    duration_ms: meta?.duration_ms,
  };

  telemetryLogs.push(entry);
  if (telemetryLogs.length > MAX_LOGS) {
    telemetryLogs.shift();
  }

  const payload = JSON.stringify(entry);
  for (const client of sseClients) {
    try {
      client.write(`data: ${payload}\n\n`);
    } catch {
      sseClients.delete(client);
    }
  }

  return entry;
}

export function getTelemetryLogs(): TelemetryLogEntry[] {
  return telemetryLogs;
}

export function clearTelemetryLogs() {
  telemetryLogs.length = 0;
}

export function registerSseClient(res: Response) {
  sseClients.add(res);
}

export function unregisterSseClient(res: Response) {
  sseClients.delete(res);
}

export function getUsageSnapshot() {
  const today = new Date().toISOString().slice(0, 10);
  if (aiUsage.usage_date !== today) {
    aiUsage.usage_date = today;
    aiUsage.request_count = 0;
    aiUsage.total_cost = 0;
    aiUsage.input_tokens = 0;
    aiUsage.output_tokens = 0;
    aiUsage.total_latency_ms = 0;
    aiUsage.fallback_triggered_count = 0;
    aiUsage.active_model = aiUsage.primary_model;
    aiUsage.by_model = {};
  }
  return {
    usage_date: aiUsage.usage_date,
    request_count: aiUsage.request_count,
    total_cost: Number(aiUsage.total_cost.toFixed(6)),
    input_tokens: aiUsage.input_tokens,
    output_tokens: aiUsage.output_tokens,
    daily_ai_request_limit: aiUsage.daily_ai_request_limit,
    daily_ai_budget: aiUsage.daily_ai_budget,
    avg_latency_ms:
      aiUsage.request_count > 0
        ? Math.round(aiUsage.total_latency_ms / aiUsage.request_count)
        : 0,
    total_http_requests: aiUsage.total_http_requests,
    error_count: aiUsage.error_count,
    active_model: aiUsage.active_model,
    primary_model: aiUsage.primary_model,
    fallback_model: aiUsage.fallback_model,
    model_token_limit: aiUsage.model_token_limit,
    fallback_triggered_count: aiUsage.fallback_triggered_count,
    by_model: aiUsage.by_model,
  };
}
