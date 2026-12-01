import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  Cpu,
  RefreshCw,
  Shield,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type {
  AdminActivitySummary,
  AiRoutingConfig,
  AiRoutingConfigResponse,
  AiUsageDashboardResponse,
  AiUsageMetrics,
  AuditLogEntry,
  TelemetryLevel,
  TelemetryLogEntry,
  UsagePeriod,
  UsageQuotaConfig,
  UserRole,
  UserSession,
} from '../../types/chessmind';

interface AdminPanelProps {
  currentUser: UserSession;
  logs: TelemetryLogEntry[];
  usage: AiUsageMetrics;
  sseConnected: boolean;
  filterRequestId: string;
  onChangeFilterRequestId: (id: string) => void;
  onClearLogs: () => Promise<void>;
  onUpdateTokenLimit: (limit: number, resetPrimary?: boolean) => Promise<void>;
  users: UserSession[];
  primaryAdminEmail: string;
  auditLogs: AuditLogEntry[];
  activity: AdminActivitySummary | null;
  onRefreshAdminData: () => Promise<void>;
  onChangeUserRole: (userId: string, role: UserRole) => Promise<void>;
  usageDashboard: AiUsageDashboardResponse | null;
  usagePeriod: UsagePeriod;
  usageUserFilter: string;
  usageProviderFilter: string;
  onChangeUsageFilters: (next: {
    period?: UsagePeriod;
    userId?: string;
    provider?: string;
  }) => void;
  onSaveQuotas: (patch: Partial<UsageQuotaConfig>) => Promise<void>;
  aiRouting: AiRoutingConfigResponse | null;
  onUpdateAiRouting: (patch: Partial<AiRoutingConfig>) => Promise<void>;
  onResetCircuits: () => Promise<void>;
}

type AdminSubTab = 'usage' | 'routing' | 'telemetry' | 'users' | 'audit';

const PERIOD_LABELS: Array<{ id: UsagePeriod; label: string }> = [
  { id: 'today', label: 'Сьогодні' },
  { id: 'week', label: 'Тиждень' },
  { id: 'month', label: 'Місяць' },
  { id: 'all', label: 'Весь час' },
];

export function AdminPanel({
  currentUser,
  logs,
  usage,
  sseConnected,
  filterRequestId,
  onChangeFilterRequestId,
  onClearLogs,
  onUpdateTokenLimit,
  users,
  primaryAdminEmail,
  auditLogs,
  activity,
  onRefreshAdminData,
  onChangeUserRole,
  usageDashboard,
  usagePeriod,
  usageUserFilter,
  usageProviderFilter,
  onChangeUsageFilters,
  onSaveQuotas,
  aiRouting,
  onUpdateAiRouting,
  onResetCircuits,
}: AdminPanelProps) {
  const [subTab, setSubTab] = useState<AdminSubTab>('usage');
  const [levelFilter, setLevelFilter] = useState<'ALL' | TelemetryLevel>('ALL');
  const [limitInput, setLimitInput] = useState(String(usage.model_token_limit));
  const [roleBusyId, setRoleBusyId] = useState<string | null>(null);

  const [dailyReqInput, setDailyReqInput] = useState(
    String(usageDashboard?.quotas.daily_request_limit ?? 200),
  );
  const [dailyBudgetInput, setDailyBudgetInput] = useState(
    String(usageDashboard?.quotas.daily_budget_usd ?? 5),
  );
  const [monthlyReqInput, setMonthlyReqInput] = useState(
    String(usageDashboard?.quotas.monthly_request_limit ?? 5000),
  );
  const [monthlyBudgetInput, setMonthlyBudgetInput] = useState(
    String(usageDashboard?.quotas.monthly_budget_usd ?? 100),
  );
  const [quotaSaving, setQuotaSaving] = useState(false);

  const [primaryProvInput, setPrimaryProvInput] = useState(
    aiRouting?.config.primary_provider ?? 'gemini',
  );
  const [primaryModelInput, setPrimaryModelInput] = useState(
    aiRouting?.config.primary_model ?? 'gemini-4-hydrogen',
  );
  const [fallbackProvInput, setFallbackProvInput] = useState(
    aiRouting?.config.fallback_provider ?? 'gemini',
  );
  const [fallbackModelInput, setFallbackModelInput] = useState(
    aiRouting?.config.fallback_model ?? 'gemini-3.1-flash-lite',
  );
  const [fallbackEnabledInput, setFallbackEnabledInput] = useState(
    aiRouting?.config.fallback_enabled ?? true,
  );
  const [maxRetriesInput, setMaxRetriesInput] = useState(
    String(aiRouting?.config.max_retries ?? 2),
  );
  const [routingSaving, setRoutingSaving] = useState(false);

  useEffect(() => {
    if (usageDashboard?.quotas) {
      setDailyReqInput(String(usageDashboard.quotas.daily_request_limit));
      setDailyBudgetInput(String(usageDashboard.quotas.daily_budget_usd));
      setMonthlyReqInput(String(usageDashboard.quotas.monthly_request_limit));
      setMonthlyBudgetInput(String(usageDashboard.quotas.monthly_budget_usd));
    }
  }, [usageDashboard?.quotas]);

  useEffect(() => {
    if (aiRouting?.config) {
      setPrimaryProvInput(aiRouting.config.primary_provider);
      setPrimaryModelInput(aiRouting.config.primary_model);
      setFallbackProvInput(aiRouting.config.fallback_provider);
      setFallbackModelInput(aiRouting.config.fallback_model);
      setFallbackEnabledInput(aiRouting.config.fallback_enabled);
      setMaxRetriesInput(String(aiRouting.config.max_retries));
    }
  }, [aiRouting?.config]);

  const filteredLogs = useMemo(() => {
    return logs
      .filter((l) => (levelFilter === 'ALL' ? true : l.level === levelFilter))
      .filter((l) =>
        filterRequestId.trim()
          ? l.request_id.toLowerCase().includes(filterRequestId.trim().toLowerCase())
          : true,
      )
      .slice()
      .reverse();
  }, [logs, levelFilter, filterRequestId]);

  const totalTokens = usage.input_tokens + usage.output_tokens;
  const primaryStats = usage.by_model[usage.primary_model];
  const primaryTokens = primaryStats
    ? primaryStats.input_tokens + primaryStats.output_tokens
    : 0;
  const tokenPct = Math.min(
    100,
    usage.model_token_limit > 0 ? (primaryTokens / usage.model_token_limit) * 100 : 0,
  );

  const handleRoleChange = async (userId: string, nextRole: UserRole) => {
    setRoleBusyId(userId);
    try {
      await onChangeUserRole(userId, nextRole);
    } finally {
      setRoleBusyId(null);
    }
  };

  const handleQuotaSubmit = async () => {
    setQuotaSaving(true);
    try {
      await onSaveQuotas({
        daily_request_limit: Number(dailyReqInput) || 200,
        daily_budget_usd: Number(dailyBudgetInput) || 5,
        monthly_request_limit: Number(monthlyReqInput) || 5000,
        monthly_budget_usd: Number(monthlyBudgetInput) || 100,
      });
    } finally {
      setQuotaSaving(false);
    }
  };

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Sub-navigation for Admin Panel */}
      <div className="px-3 pt-3 pb-2 border-b border-white/[0.07] flex items-center justify-between gap-2 bg-[#0E131D] shrink-0">
        <div className="flex items-center gap-1 bg-[#0B0E14] border border-white/10 rounded-lg p-0.5 overflow-x-auto">
          <button
            type="button"
            onClick={() => {
              setSubTab('usage');
              onRefreshAdminData();
            }}
            className={`px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 transition-colors whitespace-nowrap ${
              subTab === 'usage'
                ? 'bg-[#1E2638] text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <BarChart3 className="w-3 h-3 text-[#D4A359]" />
            <span>Витрати ШІ</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setSubTab('routing');
              onRefreshAdminData();
            }}
            className={`px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 transition-colors whitespace-nowrap ${
              subTab === 'routing'
                ? 'bg-[#1E2638] text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Cpu className="w-3 h-3 text-[#D4A359]" />
            <span>Моделі</span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('telemetry')}
            className={`px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 transition-colors whitespace-nowrap ${
              subTab === 'telemetry'
                ? 'bg-[#1E2638] text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Activity className="w-3 h-3 text-[#D4A359]" />
            <span>Логи</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setSubTab('users');
              onRefreshAdminData();
            }}
            className={`px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 transition-colors whitespace-nowrap ${
              subTab === 'users'
                ? 'bg-[#1E2638] text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Users className="w-3 h-3 text-[#D4A359]" />
            <span>Люди ({users.length})</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setSubTab('audit');
              onRefreshAdminData();
            }}
            className={`px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 transition-colors whitespace-nowrap ${
              subTab === 'audit'
                ? 'bg-[#1E2638] text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Shield className="w-3 h-3 text-[#D4A359]" />
            <span>Аудит</span>
          </button>
        </div>

        <button
          type="button"
          onClick={onRefreshAdminData}
          className="p-1.5 rounded-lg bg-[#1A2130] hover:bg-[#232D42] border border-white/10 text-slate-300 transition-colors shrink-0"
          title="Оновити адміністративні дані"
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </div>

      {subTab === 'routing' && (
        <div className="flex-1 overflow-y-auto chessmind-scroll p-4 space-y-4 bg-[#090C11]">
          <div>
            <h2 className="text-sm font-semibold text-white">Динамічний роутинг моделей ШІ</h2>
            <p className="text-xs text-slate-400">
              Змінюйте основну, резервну моделі та політику повторів без перезапуску сервера.
            </p>
          </div>

          <div className="bg-[#121722] border border-white/[0.08] rounded-lg p-3 space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400 block">Основний провайдер</span>
                <select
                  value={primaryProvInput}
                  onChange={(e) => setPrimaryProvInput(e.target.value)}
                  className="w-full bg-[#0B0E14] border border-white/10 rounded-lg px-2.5 py-1.5 text-white font-mono"
                >
                  {(aiRouting?.providers ?? []).map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400 block">Основна модель</span>
                <input
                  type="text"
                  value={primaryModelInput}
                  onChange={(e) => setPrimaryModelInput(e.target.value)}
                  className="w-full bg-[#0B0E14] border border-white/10 rounded-lg px-2.5 py-1.5 text-white font-mono"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400 block">Резервний провайдер</span>
                <select
                  value={fallbackProvInput}
                  onChange={(e) => setFallbackProvInput(e.target.value)}
                  className="w-full bg-[#0B0E14] border border-white/10 rounded-lg px-2.5 py-1.5 text-white font-mono"
                >
                  {(aiRouting?.providers ?? []).map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400 block">Резервна модель</span>
                <input
                  type="text"
                  value={fallbackModelInput}
                  onChange={(e) => setFallbackModelInput(e.target.value)}
                  className="w-full bg-[#0B0E14] border border-white/10 rounded-lg px-2.5 py-1.5 text-white font-mono"
                />
              </label>
            </div>

            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={fallbackEnabledInput}
                  onChange={(e) => setFallbackEnabledInput(e.target.checked)}
                  className="accent-[#D4A359]"
                />
                <span>Автоперемикання між моделями</span>
              </label>

              <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <span>Повторів:</span>
                <input
                  type="number"
                  min={0}
                  max={5}
                  value={maxRetriesInput}
                  onChange={(e) => setMaxRetriesInput(e.target.value)}
                  className="w-14 bg-[#0B0E14] border border-white/10 rounded px-2 py-1 text-white font-mono"
                />
              </label>
            </div>

            <button
              type="button"
              disabled={routingSaving}
              onClick={async () => {
                setRoutingSaving(true);
                try {
                  await onUpdateAiRouting({
                    primary_provider: primaryProvInput,
                    primary_model: primaryModelInput,
                    fallback_provider: fallbackProvInput,
                    fallback_model: fallbackModelInput,
                    fallback_enabled: fallbackEnabledInput,
                    max_retries: Number(maxRetriesInput) || 0,
                  });
                } finally {
                  setRoutingSaving(false);
                }
              }}
              className="w-full py-2 rounded-lg bg-[#D4A359] hover:bg-[#DFB26B] text-[#0B0E14] font-semibold text-xs transition-colors disabled:opacity-50"
            >
              {routingSaving ? 'Застосування...' : 'Застосувати конфігурацію наживо'}
            </button>
          </div>

          {/* Registered Providers & Task Capabilities */}
          <div className="bg-[#121722] border border-white/[0.08] rounded-lg p-3 space-y-2">
            <div className="text-xs font-semibold text-white">Провайдери та сумісність задач</div>
            <div className="space-y-1.5">
              {(aiRouting?.providers ?? []).map((p) => (
                <div
                  key={p.name}
                  className="rounded bg-[#0B0E14] border border-white/[0.06] px-2.5 py-2 text-[11px] font-mono flex items-center justify-between gap-2"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-white font-semibold">{p.name}</span>
                      <span className={p.configured ? 'text-emerald-400' : 'text-amber-400'}>
                        {p.configured ? 'ready' : 'no-key'}
                      </span>
                    </div>
                    <div className="text-slate-500 text-[10px]">
                      tasks: {p.supported_tasks.join(', ')}
                    </div>
                  </div>
                  <span className="text-slate-400">{p.default_model}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Circuit Breaker States */}
          <div className="bg-[#121722] border border-white/[0.08] rounded-lg p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-white">Circuit Breaker</span>
              <button
                type="button"
                onClick={onResetCircuits}
                className="px-2.5 py-1 rounded bg-[#1A2130] hover:bg-[#232D42] border border-white/10 text-[11px] text-slate-200"
              >
                Скинути стани
              </button>
            </div>
            {(aiRouting?.circuits ?? []).length === 0 ? (
              <p className="text-xs text-slate-500">Усі контури закриті (збоїв не зафіксовано).</p>
            ) : (
              <div className="space-y-1">
                {aiRouting!.circuits.map((c) => (
                  <div
                    key={c.key}
                    className="rounded bg-[#0B0E14] border border-white/[0.06] px-2.5 py-1.5 text-[11px] font-mono flex items-center justify-between"
                  >
                    <span className="text-slate-200">{c.key}</span>
                    <span
                      className={
                        c.state === 'open'
                          ? 'text-red-400'
                          : c.state === 'half-open'
                            ? 'text-amber-300'
                            : 'text-emerald-400'
                      }
                    >
                      {c.state} (err={c.failureCount})
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === 'usage' && (
        <div className="flex-1 overflow-y-auto chessmind-scroll p-4 space-y-4 bg-[#090C11]">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-white">AI Usage Dashboard</h2>
              <span className="text-[11px] font-mono text-[#D4A359]">{usage.active_model}</span>
            </div>

            {/* Period selector */}
            <div className="grid grid-cols-4 gap-1 bg-[#0B0E14] border border-white/10 rounded-lg p-1">
              {PERIOD_LABELS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onChangeUsageFilters({ period: p.id })}
                  className={`py-1 rounded-md text-[11px] font-medium transition-colors ${
                    usagePeriod === p.id
                      ? 'bg-[#1E2638] text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {/* User & Provider Filters */}
            <div className="grid grid-cols-2 gap-2">
              <select
                value={usageUserFilter}
                onChange={(e) => onChangeUsageFilters({ userId: e.target.value })}
                className="bg-[#121722] border border-white/10 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-200"
              >
                <option value="">Усі користувачі</option>
                {users.map((u) => (
                  <option key={u.user_id} value={u.user_id}>
                    {u.username} ({u.email})
                  </option>
                ))}
              </select>

              <select
                value={usageProviderFilter}
                onChange={(e) => onChangeUsageFilters({ provider: e.target.value })}
                className="bg-[#121722] border border-white/10 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-200"
              >
                <option value="">Усі провайдери</option>
                {(usageDashboard?.available_providers ?? ['gemini', 'mock']).map((prov) => (
                  <option key={prov} value={prov}>
                    {prov}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {usageDashboard ? (
            <>
              {/* Summary KPIs */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="bg-[#121722] border border-white/[0.08] rounded-lg px-2.5 py-2">
                  <div className="text-[11px] text-slate-400">Запити</div>
                  <div className="text-sm font-mono font-semibold text-white tabular-nums mt-0.5">
                    {usageDashboard.summary.requests}
                  </div>
                </div>
                <div className="bg-[#121722] border border-white/[0.08] rounded-lg px-2.5 py-2">
                  <div className="text-[11px] text-slate-400">Токени (вх / вих)</div>
                  <div className="text-xs font-mono font-semibold text-[#D4A359] tabular-nums mt-0.5">
                    {usageDashboard.summary.input_tokens} / {usageDashboard.summary.output_tokens}
                  </div>
                </div>
                <div className="bg-[#121722] border border-white/[0.08] rounded-lg px-2.5 py-2">
                  <div className="text-[11px] text-slate-400">Витрати</div>
                  <div className="text-sm font-mono font-semibold text-emerald-400 tabular-nums mt-0.5">
                    ${usageDashboard.summary.total_cost.toFixed(4)}
                  </div>
                </div>
                <div className="bg-[#121722] border border-white/[0.08] rounded-lg px-2.5 py-2">
                  <div className="text-[11px] text-slate-400">Сер. затримка</div>
                  <div className="text-sm font-mono font-semibold text-sky-400 tabular-nums mt-0.5">
                    {usageDashboard.summary.avg_latency_ms} ms
                  </div>
                </div>
                <div className="bg-[#121722] border border-white/[0.08] rounded-lg px-2.5 py-2">
                  <div className="text-[11px] text-slate-400">Всього токенів</div>
                  <div className="text-sm font-mono font-semibold text-white tabular-nums mt-0.5">
                    {usageDashboard.summary.total_tokens}
                  </div>
                </div>
                <div className="bg-[#121722] border border-white/[0.08] rounded-lg px-2.5 py-2">
                  <div className="text-[11px] text-slate-400">Помилки</div>
                  <div className="text-sm font-mono font-semibold text-red-400 tabular-nums mt-0.5">
                    {usageDashboard.summary.error_count}
                  </div>
                </div>
                <div className="bg-[#121722] border border-white/[0.08] rounded-lg px-2.5 py-2">
                  <div className="text-[11px] text-slate-400">Повторні запити</div>
                  <div className="text-sm font-mono font-semibold text-amber-300 tabular-nums mt-0.5">
                    {usageDashboard.summary.retry_count}
                  </div>
                </div>
                <div className="bg-[#121722] border border-white/[0.08] rounded-lg px-2.5 py-2">
                  <div className="text-[11px] text-slate-400">Перемикання</div>
                  <div className="text-sm font-mono font-semibold text-sky-300 tabular-nums mt-0.5">
                    {usageDashboard.summary.switch_count}
                  </div>
                </div>
              </div>

              {/* Daily & Monthly Limits & Remaining */}
              <div className="bg-[#121722] border border-white/[0.08] rounded-lg p-3 space-y-2.5">
                <div className="text-xs font-semibold text-white">Денні та місячні ліміти</div>
                <div className="grid grid-cols-2 gap-2 text-[11px] font-mono tabular-nums">
                  <div className="bg-[#0B0E14] rounded-md p-2 border border-white/[0.06]">
                    <div className="text-slate-400">День (запити)</div>
                    <div className="text-white mt-0.5">
                      {usageDashboard.quota_status.daily_requests_used} /{' '}
                      {usageDashboard.quotas.daily_request_limit}
                    </div>
                    <div className="text-emerald-400 text-[10px]">
                      Залишок: {usageDashboard.quota_status.daily_requests_remaining}
                    </div>
                  </div>
                  <div className="bg-[#0B0E14] rounded-md p-2 border border-white/[0.06]">
                    <div className="text-slate-400">День (бюджет)</div>
                    <div className="text-white mt-0.5">
                      ${usageDashboard.quota_status.daily_cost_used.toFixed(4)} / $
                      {usageDashboard.quotas.daily_budget_usd.toFixed(2)}
                    </div>
                    <div className="text-emerald-400 text-[10px]">
                      Залишок: ${usageDashboard.quota_status.daily_budget_remaining.toFixed(4)}
                    </div>
                  </div>
                  <div className="bg-[#0B0E14] rounded-md p-2 border border-white/[0.06]">
                    <div className="text-slate-400">Місяць (запити)</div>
                    <div className="text-white mt-0.5">
                      {usageDashboard.quota_status.monthly_requests_used} /{' '}
                      {usageDashboard.quotas.monthly_request_limit}
                    </div>
                    <div className="text-emerald-400 text-[10px]">
                      Залишок: {usageDashboard.quota_status.monthly_requests_remaining}
                    </div>
                  </div>
                  <div className="bg-[#0B0E14] rounded-md p-2 border border-white/[0.06]">
                    <div className="text-slate-400">Місяць (бюджет)</div>
                    <div className="text-white mt-0.5">
                      ${usageDashboard.quota_status.monthly_cost_used.toFixed(4)} / $
                      {usageDashboard.quotas.monthly_budget_usd.toFixed(2)}
                    </div>
                    <div className="text-emerald-400 text-[10px]">
                      Залишок: ${usageDashboard.quota_status.monthly_budget_remaining.toFixed(4)}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-4 gap-1.5 pt-1 text-[11px]">
                  <label className="space-y-0.5">
                    <span className="text-slate-400 block">Ден. req</span>
                    <input
                      type="number"
                      min={1}
                      value={dailyReqInput}
                      onChange={(e) => setDailyReqInput(e.target.value)}
                      className="w-full bg-[#0B0E14] border border-white/10 rounded px-2 py-1 font-mono text-white"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-slate-400 block">Ден. $</span>
                    <input
                      type="number"
                      min={0.01}
                      step={0.1}
                      value={dailyBudgetInput}
                      onChange={(e) => setDailyBudgetInput(e.target.value)}
                      className="w-full bg-[#0B0E14] border border-white/10 rounded px-2 py-1 font-mono text-white"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-slate-400 block">Міс. req</span>
                    <input
                      type="number"
                      min={1}
                      value={monthlyReqInput}
                      onChange={(e) => setMonthlyReqInput(e.target.value)}
                      className="w-full bg-[#0B0E14] border border-white/10 rounded px-2 py-1 font-mono text-white"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-slate-400 block">Міс. $</span>
                    <input
                      type="number"
                      min={0.01}
                      step={1}
                      value={monthlyBudgetInput}
                      onChange={(e) => setMonthlyBudgetInput(e.target.value)}
                      className="w-full bg-[#0B0E14] border border-white/10 rounded px-2 py-1 font-mono text-white"
                    />
                  </label>
                </div>
                <button
                  type="button"
                  disabled={quotaSaving}
                  onClick={handleQuotaSubmit}
                  className="w-full py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#232D42] border border-white/10 text-xs text-slate-200 disabled:opacity-50"
                >
                  {quotaSaving ? 'Збереження...' : 'Оновити ліміти та бюджети'}
                </button>
              </div>

              {/* Per-Model Breakdown */}
              <div className="bg-[#121722] border border-white/[0.08] rounded-lg p-3 space-y-2">
                <div className="text-xs font-semibold text-white">За моделями</div>
                {usageDashboard.by_model.length === 0 ? (
                  <p className="text-xs text-slate-500">Записів за обраний період немає.</p>
                ) : (
                  <div className="space-y-1.5">
                    {usageDashboard.by_model.map((m) => (
                      <div
                        key={`${m.provider}:${m.model}`}
                        className="rounded-md bg-[#0B0E14] border border-white/[0.06] px-2.5 py-2 text-[11px] font-mono tabular-nums space-y-0.5"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-white font-semibold">{m.model}</span>
                          <span className="text-[#D4A359]">{m.provider}</span>
                        </div>
                        <div className="flex items-center justify-between text-slate-400">
                          <span>
                            {m.requests} req · {m.input_tokens}↗ {m.output_tokens}↘ tok
                          </span>
                          <span className="text-emerald-400">${m.cost.toFixed(4)}</span>
                        </div>
                        <div className="flex items-center justify-between text-slate-500">
                          <span>avg {m.avg_latency_ms}ms · err {m.errors}</span>
                          <span>retry {m.retries} · switch {m.switches_to_model}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Per-Provider & Per-User */}
              {usageDashboard.by_provider.length > 0 && (
                <div className="bg-[#121722] border border-white/[0.08] rounded-lg p-3 space-y-2">
                  <div className="text-xs font-semibold text-white">За провайдерами</div>
                  <div className="space-y-1 text-[11px] font-mono tabular-nums">
                    {usageDashboard.by_provider.map((p) => (
                      <div
                        key={p.provider}
                        className="flex items-center justify-between bg-[#0B0E14] border border-white/[0.06] rounded px-2.5 py-1.5"
                      >
                        <span className="text-slate-200">{p.provider}</span>
                        <span className="text-slate-400">
                          {p.requests} req · {p.total_tokens} tok · ${p.cost.toFixed(4)} · {p.avg_latency_ms}ms
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {usageDashboard.by_user.length > 0 && (
                <div className="bg-[#121722] border border-white/[0.08] rounded-lg p-3 space-y-2">
                  <div className="text-xs font-semibold text-white">За користувачами</div>
                  <div className="space-y-1 text-[11px] font-mono tabular-nums">
                    {usageDashboard.by_user.map((u) => (
                      <div
                        key={u.user_id}
                        className="flex items-center justify-between bg-[#0B0E14] border border-white/[0.06] rounded px-2.5 py-1.5 gap-2"
                      >
                        <span className="text-slate-200 truncate">{u.username}</span>
                        <span className="text-slate-400 shrink-0">
                          {u.requests} req · {u.total_tokens} tok · ${u.cost.toFixed(4)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Recent Request History */}
              <div className="bg-[#121722] border border-white/[0.08] rounded-lg p-3 space-y-2">
                <div className="text-xs font-semibold text-white">Історія AI-запитів</div>
                {usageDashboard.recent_events.length === 0 ? (
                  <p className="text-xs text-slate-500">Історія запитів порожня.</p>
                ) : (
                  <div className="space-y-1.5 max-h-56 overflow-y-auto chessmind-scroll">
                    {usageDashboard.recent_events.map((ev) => (
                      <div
                        key={ev.id}
                        className="rounded bg-[#0B0E14] border border-white/[0.06] px-2.5 py-1.5 text-[11px] font-mono space-y-0.5"
                      >
                        <div className="flex items-center justify-between">
                          <span className={ev.success ? 'text-emerald-400' : 'text-red-400'}>
                            [{ev.task_type}] {ev.model}
                          </span>
                          <span className="text-slate-500">
                            {ev.timestamp.slice(11, 19)} · {ev.latency_ms}ms
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-slate-400">
                          <span>
                            {ev.username || ev.user_id} · {ev.input_tokens}↗/{ev.output_tokens}↘
                          </span>
                          <span>${ev.cost.toFixed(4)}</span>
                        </div>
                        {(ev.switched_from_model || ev.error_kind) && (
                          <div className="text-amber-300 text-[10px]">
                            {ev.switched_from_model ? `switch from ${ev.switched_from_model}` : ''}{' '}
                            {ev.error_kind ? `err:${ev.error_kind}` : ''}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="text-xs text-slate-500 py-8 text-center">Завантаження метрик...</div>
          )}
        </div>
      )}

      {subTab === 'telemetry' && (
        <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
          <div className="p-4 border-b border-white/[0.07] space-y-3 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-white">Токени, ліміти та потік логів</h2>
                <p className="text-xs text-slate-400">
                  Активна модель:{' '}
                  <span className="font-mono text-[#D4A359]">{usage.active_model}</span>
                  <span className="mx-1.5 text-slate-600" aria-hidden="true">
                    ·
                  </span>
                  <span className={sseConnected ? 'text-emerald-400' : 'text-amber-400'}>
                    {sseConnected ? 'Потік активний' : 'Очікування'}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={onClearLogs}
                className="p-1.5 rounded-lg bg-[#1A2130] hover:bg-red-950/60 border border-white/10 text-slate-400 hover:text-red-300 transition-colors"
                title="Очистити логи"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-4 gap-2">
              <div className="bg-[#0B0E14] border border-white/[0.07] rounded-lg px-2.5 py-2">
                <div className="text-[11px] text-slate-400">Токени</div>
                <div className="text-sm font-mono font-semibold text-white tabular-nums mt-0.5">
                  {totalTokens}
                </div>
              </div>
              <div className="bg-[#0B0E14] border border-white/[0.07] rounded-lg px-2.5 py-2">
                <div className="text-[11px] text-slate-400">AI-запити</div>
                <div className="text-sm font-mono font-semibold text-[#D4A359] tabular-nums mt-0.5">
                  {usage.request_count}
                </div>
              </div>
              <div className="bg-[#0B0E14] border border-white/[0.07] rounded-lg px-2.5 py-2">
                <div className="text-[11px] text-slate-400">Перемикань</div>
                <div className="text-sm font-mono font-semibold text-sky-400 tabular-nums mt-0.5">
                  {usage.fallback_triggered_count}
                </div>
              </div>
              <div className="bg-[#0B0E14] border border-white/[0.07] rounded-lg px-2.5 py-2">
                <div className="text-[11px] text-slate-400">Вартість</div>
                <div className="text-sm font-mono font-semibold text-emerald-400 tabular-nums mt-0.5">
                  ${usage.total_cost.toFixed(4)}
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono tabular-nums">
                <span>
                  Ліміт {usage.primary_model} → {usage.fallback_model}
                </span>
                <span>
                  {primaryTokens} / {usage.model_token_limit} tok
                </span>
              </div>
              <div className="h-1.5 w-full bg-[#0B0E14] rounded-full overflow-hidden border border-white/[0.06]">
                <div
                  className="h-full bg-[#D4A359] transition-all duration-300"
                  style={{ width: `${Math.max(tokenPct, primaryTokens > 0 ? 3 : 0)}%` }}
                />
              </div>
            </div>

            <div className="flex items-center gap-2 text-xs">
              <input
                type="number"
                min={100}
                value={limitInput}
                onChange={(e) => setLimitInput(e.target.value)}
                className="w-28 bg-[#0B0E14] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white"
                title="Поріг токенів для автопереходу на резервну модель"
              />
              <button
                type="button"
                onClick={() => onUpdateTokenLimit(Number(limitInput) || 25000)}
                className="px-3 py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#232D42] border border-white/10 text-xs text-slate-200"
              >
                Задати ліміт
              </button>
              <button
                type="button"
                onClick={() => onUpdateTokenLimit(Number(limitInput) || 25000, true)}
                className="px-2.5 py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#232D42] border border-white/10 text-xs text-slate-300 flex items-center gap-1"
                title="Повернути основну модель"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Скинути</span>
              </button>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <div className="flex items-center bg-[#0B0E14] border border-white/10 rounded-lg p-0.5 shrink-0">
                {(['ALL', 'INFO', 'WARNING', 'ERROR'] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setLevelFilter(lvl)}
                    className={`px-2 py-1 rounded-md text-[11px] font-mono transition-colors ${
                      levelFilter === lvl
                        ? 'bg-[#1E2638] text-white font-semibold'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {lvl === 'ALL' ? 'Всі' : lvl}
                  </button>
                ))}
              </div>
              <div className="relative flex-1 min-w-0">
                <input
                  type="text"
                  value={filterRequestId}
                  onChange={(e) => onChangeFilterRequestId(e.target.value)}
                  placeholder="Пошук за request_id..."
                  className="w-full bg-[#0B0E14] border border-white/10 rounded-lg pl-2.5 pr-7 py-1 text-[11px] font-mono text-slate-200"
                />
                {filterRequestId && (
                  <button
                    type="button"
                    onClick={() => onChangeFilterRequestId('')}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto chessmind-scroll p-3 space-y-1.5 bg-[#090C11]">
            {filteredLogs.length === 0 ? (
              <div className="text-xs text-slate-500 text-center py-8">Немає записів.</div>
            ) : (
              filteredLogs.map((log) => (
                <div
                  key={log.id}
                  className="rounded-md bg-[#111622]/70 border border-white/[0.05] px-2.5 py-2 font-mono text-[11px] leading-relaxed text-slate-300"
                >
                  <span className="text-slate-500">{log.timestamp}</span>{' '}
                  <span
                    className={
                      log.level === 'ERROR'
                        ? 'text-red-400 font-semibold'
                        : log.level === 'WARNING'
                          ? 'text-amber-400 font-semibold'
                          : 'text-emerald-400 font-semibold'
                    }
                  >
                    {log.level}
                  </span>{' '}
                  <span className="text-slate-200 break-all">{log.message}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {subTab === 'users' && (
        <div className="flex-1 overflow-y-auto chessmind-scroll p-4 space-y-3 bg-[#090C11]">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-white">Користувачі та ролі RBAC</h2>
              <p className="text-xs text-slate-400">
                Серверне керування правами доступу. Головний адмін захищений.
              </p>
            </div>
          </div>

          {users.length === 0 ? (
            <div className="text-xs text-slate-500 text-center py-8">Користувачів поки немає.</div>
          ) : (
            <div className="space-y-2">
              {users.map((u) => {
                const isPrimary = u.email.toLowerCase() === primaryAdminEmail.toLowerCase();
                const isSelf = u.user_id === currentUser.user_id;
                const locked = isPrimary || isSelf;
                return (
                  <div
                    key={u.user_id}
                    className="rounded-lg bg-[#121722] border border-white/[0.08] p-3 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-white truncate">
                            {u.username}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-mono uppercase tracking-wider ${
                              u.role === 'admin'
                                ? 'bg-[#D4A359]/20 text-[#D4A359] border border-[#D4A359]/40'
                                : 'bg-slate-800 text-slate-300 border border-white/10'
                            }`}
                          >
                            {u.role}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-slate-400 truncate mt-0.5">
                          {u.email}
                        </div>
                      </div>

                      <div className="shrink-0 flex items-center gap-1.5">
                        {locked ? (
                          <span className="text-[10px] text-slate-500 flex items-center gap-1">
                            <ShieldCheck className="w-3.5 h-3.5 text-[#D4A359]" />
                            <span>Захищено</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={roleBusyId === u.user_id}
                            onClick={() =>
                              handleRoleChange(u.user_id, u.role === 'admin' ? 'player' : 'admin')
                            }
                            className="px-2.5 py-1 rounded-md bg-[#1A2130] hover:bg-[#232D42] border border-white/10 text-[11px] text-slate-200 disabled:opacity-50"
                          >
                            {u.role === 'admin' ? 'Зробити player' : 'Надати admin'}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono tabular-nums pt-1 border-t border-white/[0.05]">
                      <span>
                        Auth: {u.auth_provider === 'google' ? 'Google OAuth' : 'Local'}
                        {u.email_verified ? ' (verified)' : ''}
                      </span>
                      <span>
                        {u.games_played} партій · {u.adaptive_elo} Elo
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {subTab === 'audit' && (
        <div className="flex-1 overflow-y-auto chessmind-scroll p-4 space-y-4 bg-[#090C11]">
          {activity && (
            <div className="space-y-2">
              <h2 className="text-sm font-semibold text-white">Ігрова активність платформи</h2>
              <div className="grid grid-cols-4 gap-2">
                <div className="bg-[#121722] border border-white/[0.08] rounded-lg px-2.5 py-2">
                  <div className="text-[11px] text-slate-400">Користувачів</div>
                  <div className="text-sm font-mono font-semibold text-white tabular-nums mt-0.5">
                    {activity.total_users}
                  </div>
                </div>
                <div className="bg-[#121722] border border-white/[0.08] rounded-lg px-2.5 py-2">
                  <div className="text-[11px] text-slate-400">Партій</div>
                  <div className="text-sm font-mono font-semibold text-[#D4A359] tabular-nums mt-0.5">
                    {activity.total_games}
                  </div>
                </div>
                <div className="bg-[#121722] border border-white/[0.08] rounded-lg px-2.5 py-2">
                  <div className="text-[11px] text-slate-400">Завершено</div>
                  <div className="text-sm font-mono font-semibold text-emerald-400 tabular-nums mt-0.5">
                    {activity.completed_games}
                  </div>
                </div>
                <div className="bg-[#121722] border border-white/[0.08] rounded-lg px-2.5 py-2">
                  <div className="text-[11px] text-slate-400">Ходів</div>
                  <div className="text-sm font-mono font-semibold text-sky-400 tabular-nums mt-0.5">
                    {activity.total_moves}
                  </div>
                </div>
              </div>
            </div>
          )}

          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-slate-200 uppercase tracking-wider">
              Журнал системних подій (Audit Log)
            </h3>
            {auditLogs.length === 0 ? (
              <div className="text-xs text-slate-500 text-center py-6">Подій ще немає.</div>
            ) : (
              <div className="space-y-1.5">
                {auditLogs.map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-md bg-[#121722] border border-white/[0.07] px-3 py-2 text-[11px] space-y-0.5"
                  >
                    <div className="flex items-center justify-between gap-2 font-mono">
                      <span className="text-[#D4A359] font-semibold">{entry.action}</span>
                      <span className="text-slate-500">{entry.timestamp.slice(0, 19).replace('T', ' ')}</span>
                    </div>
                    <div className="text-slate-300">{entry.details}</div>
                    <div className="text-slate-500 font-mono">
                      {entry.actor_name} ({entry.actor_email}) · req:{entry.request_id.slice(0, 8)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
