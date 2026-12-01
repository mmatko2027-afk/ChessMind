import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { LogOut, ShieldCheck, Shuffle, Trophy } from 'lucide-react';
import { ChessBoard3D } from './components/chess3d/ChessBoard3D';
import { CoachPanel } from './components/panels/CoachPanel';
import { HistoryPanel } from './components/panels/HistoryPanel';
import { AdminPanel } from './components/panels/AdminPanel';
import { useGameWebSocket } from './hooks/useGameWebSocket';
import { apiFetch, getAccessToken, refreshAccessToken, setAccessToken } from './utils/authClient';
import type { SelectedPieceInfo } from './utils/pieceGuides';
import type {
  AdminActivitySummary,
  AiRoutingConfig,
  AiRoutingConfigResponse,
  AiUsageDashboardResponse,
  AiUsageMetrics,
  AuditLogEntry,
  CoachResponse,
  EngineEvalSnapshot,
  ErrorResponse,
  GameHistoryItem,
  GameLevel,
  GameMode,
  GameStateResponse,
  HintResponse,
  MoveResponse,
  Playstyle,
  StarterMode,
  TelemetryLogEntry,
  UsagePeriod,
  UsageQuotaConfig,
  UserRole,
  UserSession,
} from './types/chessmind';

type SidebarTab = 'coach' | 'history' | 'admin';
type AuthMode = 'login' | 'register';

const INITIAL_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const DEFAULT_USAGE: AiUsageMetrics = {
  usage_date: new Date().toISOString().slice(0, 10),
  request_count: 0,
  total_cost: 0,
  input_tokens: 0,
  output_tokens: 0,
  daily_ai_request_limit: 100,
  daily_ai_budget: 1.0,
  avg_latency_ms: 0,
  total_http_requests: 0,
  error_count: 0,
  active_model: 'gemini-4-hydrogen',
  primary_model: 'gemini-4-hydrogen',
  fallback_model: 'gemini-3.1-flash-lite',
  model_token_limit: 25000,
  fallback_triggered_count: 0,
  by_model: {},
};

const LEVEL_CARDS: Array<{ id: GameLevel; title: string; elo: string; desc: string }> = [
  {
    id: 'beginner',
    title: 'Початківець',
    elo: '800–1000 Elo',
    desc: 'Інтерактивні підказки про рух і взяття фігур під час гри.',
  },
  {
    id: 'intermediate',
    title: 'Середній',
    elo: '1100–1750 Elo',
    desc: 'Адаптивний суперник без повторів, підлаштовується під ваш стиль.',
  },
  {
    id: 'advanced',
    title: 'Високий',
    elo: '1800–2100 Elo',
    desc: 'Сильний Stockfish (глибина 13). Підказки лише за вашим запитом.',
  },
  {
    id: 'expert',
    title: 'Експерт',
    elo: '2300–2600+ Elo',
    desc: 'Повна потужність Stockfish 19 без обмежень (глибина 16+).',
  },
];

const GAME_MODE_OPTIONS: Array<{ id: GameMode; label: string }> = [
  { id: 'classic', label: 'Класика' },
  { id: 'blitz', label: 'Бліц (3+2)' },
  { id: 'rapid', label: 'Рапід (10+5)' },
  { id: 'puzzle', label: 'Тактика / Задачі' },
  { id: 'survival', label: 'Виживання (3 життя)' },
  { id: 'training', label: 'Тренування' },
  { id: 'challenge', label: 'Виклик' },
  { id: 'custom', label: 'Власні правила' },
];

const PLAYSTYLE_OPTIONS: Array<{ id: Playstyle; label: string }> = [
  { id: 'balanced', label: 'Збалансований' },
  { id: 'aggressive', label: 'Агресивний' },
  { id: 'defensive', label: 'Захисний' },
  { id: 'tactical', label: 'Тактичний' },
  { id: 'positional', label: 'Позиційний' },
  { id: 'random', label: 'Випадковий' },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<SidebarTab>('coach');
  const [zenMode, setZenMode] = useState(false);

  // Auth state
  const [authChecked, setAuthChecked] = useState(false);
  const [user, setUser] = useState<UserSession | null>(null);
  const [authMode, setAuthMode] = useState<AuthMode>('login');
  const [loginName, setLoginName] = useState('');
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [googleOAuthConfigured, setGoogleOAuthConfigured] = useState(false);
  const [googleCallbackUrl, setGoogleCallbackUrl] = useState('');

  // Match setup
  const [newGameOpen, setNewGameOpen] = useState(false);
  const [selectedLevel, setSelectedLevel] = useState<GameLevel>('beginner');
  const [selectedMode, setSelectedMode] = useState<GameMode>('classic');
  const [selectedPlaystyle, setSelectedPlaystyle] = useState<Playstyle>('balanced');
  const [selectedStarter, setSelectedStarter] = useState<StarterMode>('random');
  const [customTimeMins, setCustomTimeMins] = useState(5);
  const [customIncrementSec, setCustomIncrementSec] = useState(3);
  const [customEloInput, setCustomEloInput] = useState(1500);
  const [customFenInput, setCustomFenInput] = useState('');
  const [creatingGame, setCreatingGame] = useState(false);

  // Active game & board state
  const [game, setGame] = useState<GameStateResponse | null>(null);
  const [moveBusy, setMoveBusy] = useState(false);
  const [selectedPiece, setSelectedPiece] = useState<SelectedPieceInfo | null>(null);
  const [hintMove, setHintMove] = useState<{ from: string; to: string } | null>(null);
  const [gameOverDismissedForId, setGameOverDismissedForId] = useState<string | null>(null);

  // Coach & model fallback state
  const [coachResponse, setCoachResponse] = useState<CoachResponse | null>(null);
  const [coachError, setCoachError] = useState<ErrorResponse | null>(null);
  const [coachLoading, setCoachLoading] = useState(false);
  const [autoFallback, setAutoFallback] = useState(true);

  // History state
  const [history, setHistory] = useState<GameHistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [previewFen, setPreviewFen] = useState<string | null>(null);

  // Admin-only telemetry, RBAC, audit & activity
  const [logs, setLogs] = useState<TelemetryLogEntry[]>([]);
  const [usage, setUsage] = useState<AiUsageMetrics>(DEFAULT_USAGE);
  const [sseConnected, setSseConnected] = useState(false);
  const [filterRequestId, setFilterRequestId] = useState('');
  const [adminUsers, setAdminUsers] = useState<UserSession[]>([]);
  const [primaryAdminEmail, setPrimaryAdminEmail] = useState('chess.m.m.mind@gmail.com');
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [adminActivity, setAdminActivity] = useState<AdminActivitySummary | null>(null);
  const [usageDashboard, setUsageDashboard] = useState<AiUsageDashboardResponse | null>(null);
  const [usagePeriod, setUsagePeriod] = useState<UsagePeriod>('today');
  const [usageUserFilter, setUsageUserFilter] = useState('');
  const [usageProviderFilter, setUsageProviderFilter] = useState('');
  const [aiRouting, setAiRouting] = useState<AiRoutingConfigResponse | null>(null);

  // Notice banner
  const [bannerNotice, setBannerNotice] = useState<{
    kind: 'error' | 'info';
    text: string;
  } | null>(null);

  const initDoneRef = useRef(false);

  const showNotice = useCallback((kind: 'error' | 'info', text: string) => {
    setBannerNotice({ kind, text });
  }, []);

  useEffect(() => {
    if (!bannerNotice) return;
    const t = setTimeout(() => setBannerNotice(null), 4500);
    return () => clearTimeout(t);
  }, [bannerNotice]);

  const fetchHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const res = await apiFetch('/api/games/history');
      if (res.ok) {
        const data = (await res.json()) as { games?: GameHistoryItem[] };
        setHistory(data.games ?? []);
      }
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const refreshAdminTelemetry = useCallback(async () => {
    if (!user?.is_admin) return;
    try {
      const res = await apiFetch('/api/telemetry/logs');
      if (!res.ok) return;
      const data = await res.json();
      setLogs(data.logs ?? []);
      if (data.usage) setUsage(data.usage);
    } catch {
      // Ignore transient hiccup
    }
  }, [user?.is_admin]);

  const fetchUsageDashboard = useCallback(
    async (
      periodVal = usagePeriod,
      userVal = usageUserFilter,
      providerVal = usageProviderFilter,
    ) => {
      if (!user?.is_admin) return;
      const params = new URLSearchParams({ period: periodVal });
      if (userVal) params.set('user_id', userVal);
      if (providerVal) params.set('provider', providerVal);
      const res = await apiFetch(`/api/admin/usage/dashboard?${params.toString()}`);
      if (res.ok) {
        const d = (await res.json()) as AiUsageDashboardResponse;
        setUsageDashboard(d);
      }
    },
    [user?.is_admin, usagePeriod, usageUserFilter, usageProviderFilter],
  );

  const refreshAdminData = useCallback(async () => {
    if (!user?.is_admin) return;
    try {
      const [usersRes, auditRes, activityRes, aiCfgRes] = await Promise.all([
        apiFetch('/api/admin/users'),
        apiFetch('/api/admin/audit-logs'),
        apiFetch('/api/admin/activity'),
        apiFetch('/api/admin/ai-config'),
      ]);
      if (usersRes.ok) {
        const d = await usersRes.json();
        setAdminUsers(d.users ?? []);
        if (d.primary_admin_email) setPrimaryAdminEmail(d.primary_admin_email);
      }
      if (auditRes.ok) {
        const d = await auditRes.json();
        setAuditLogs(d.logs ?? []);
      }
      if (activityRes.ok) {
        const d = (await activityRes.json()) as AdminActivitySummary;
        setAdminActivity(d);
      }
      if (aiCfgRes.ok) {
        const d = (await aiCfgRes.json()) as AiRoutingConfigResponse;
        setAiRouting(d);
      }
      await fetchUsageDashboard();
    } catch {
      // Ignore transient hiccup
    }
  }, [user?.is_admin, fetchUsageDashboard]);

  const { wsConnected, sendMove } = useGameWebSocket({
    gameId: game?.game_id ?? null,
    onGameState: useCallback(
      (nextState) => {
        setGame((prev) => {
          if (
            prev &&
            prev.game_id === nextState.game_id &&
            nextState.moves.length < prev.moves.length
          ) {
            return prev;
          }
          return nextState;
        });
        setMoveBusy(false);
        setHintMove(null);
        fetchHistory();
      },
      [fetchHistory],
    ),
    onError: useCallback(
      (err) => {
        setMoveBusy(false);
        showNotice('error', err.message);
      },
      [showNotice],
    ),
  });

  const loadSession = useCallback(async () => {
    const res = await apiFetch('/api/auth/me', {}, false);
    const data = (await res.json()) as {
      authenticated: boolean;
      user: UserSession | null;
      google_oauth_configured?: boolean;
      google_callback_url?: string;
    };
    setGoogleOAuthConfigured(Boolean(data.google_oauth_configured));
    if (data.google_callback_url) setGoogleCallbackUrl(data.google_callback_url);

    if (data.authenticated && data.user) {
      setUser(data.user);
      if (data.user.recommended_level) {
        setSelectedLevel(data.user.recommended_level);
      }
      setNewGameOpen(true);
      fetchHistory();
      return true;
    }
    return false;
  }, [fetchHistory]);

  const refreshProgression = useCallback(async () => {
    if (!user) return;
    try {
      const res = await apiFetch('/api/games/progression');
      if (res.ok) {
        const prog = await res.json();
        setUser((prev) => (prev ? { ...prev, ...prog } : prev));
      }
    } catch {
      // Ignore
    }
  }, [user]);

  // Live chess clock client tick for Blitz/Rapid/Custom timed modes
  useEffect(() => {
    if (!game || game.status !== 'active' || !game.clocks) return;
    const interval = setInterval(() => {
      setGame((prev) => {
        if (!prev || prev.status !== 'active' || !prev.clocks) return prev;
        const turnKey = prev.current_turn === 'white' ? 'white_ms' : 'black_ms';
        const nextMs = Math.max(0, prev.clocks[turnKey] - 1000);
        return {
          ...prev,
          clocks: {
            ...prev.clocks,
            [turnKey]: nextMs,
          },
        };
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [game?.game_id, game?.status, Boolean(game?.clocks)]);

  // Bootstrap session check
  useEffect(() => {
    if (initDoneRef.current) return;
    initDoneRef.current = true;

    (async () => {
      try {
        const ok = await loadSession();
        if (!ok) {
          const refreshed = await refreshAccessToken();
          if (refreshed) {
            await loadSession();
          }
        }
      } finally {
        setAuthChecked(true);
      }
    })();
  }, [loadSession]);

  // Listen for Google OAuth popup postMessage completion
  useEffect(() => {
    const onMessage = async (event: MessageEvent) => {
      if (!event.data || typeof event.data !== 'object') return;
      const payload = event.data as {
        type?: string;
        accessToken?: string | null;
        message?: string;
      };
      if (payload.type === 'OAUTH_AUTH_SUCCESS') {
        if (payload.accessToken) {
          setAccessToken(payload.accessToken);
        }
        setLoginError(null);
        await loadSession();
      } else if (payload.type === 'OAUTH_AUTH_ERROR') {
        setLoginError(payload.message || 'Не вдалося увійти через Google.');
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [loadSession]);

  // Admin-only SSE log subscription & initial admin data fetch
  useEffect(() => {
    if (!user?.is_admin) {
      setSseConnected(false);
      return;
    }

    refreshAdminTelemetry();
    refreshAdminData();

    const token = getAccessToken();
    const sseUrl = token
      ? `/api/telemetry/stream?token=${encodeURIComponent(token)}`
      : '/api/telemetry/stream';
    const eventSource = new EventSource(sseUrl, { withCredentials: true });
    eventSource.onopen = () => setSseConnected(true);
    eventSource.onerror = () => setSseConnected(false);
    eventSource.onmessage = (event) => {
      try {
        const entry = JSON.parse(event.data) as TelemetryLogEntry;
        setLogs((prev) => {
          if (prev.some((l) => l.id === entry.id)) return prev;
          const next = [...prev, entry];
          return next.length > 350 ? next.slice(next.length - 350) : next;
        });
        refreshAdminTelemetry();
      } catch {
        // Ignore malformed event
      }
    };

    return () => {
      eventSource.close();
    };
  }, [user?.is_admin, refreshAdminTelemetry, refreshAdminData]);

  const handleGoogleSignIn = async () => {
    setLoginError(null);
    setLoginBusy(true);
    try {
      const res = await apiFetch('/api/auth/google/url', {}, false);
      const data = (await res.json()) as {
        configured?: boolean;
        url?: string;
        redirect_uri?: string;
        error?: { message?: string };
      };
      if (!res.ok || !data.configured || !data.url) {
        setLoginError(
          `${data.error?.message || 'Google OAuth не налаштовано.'}${
            data.redirect_uri ? ` Callback URI: ${data.redirect_uri}` : ''
          }`,
        );
        return;
      }

      const popup = window.open(
        data.url,
        'chessmind_google_oauth',
        'width=520,height=640,noopener=false',
      );
      if (!popup) {
        setLoginError('Браузер заблокував спливаюче вікно Google-авторизації. Дозвольте popup-вікна.');
      }
    } catch {
      setLoginError('Помилка зʼєднання при запуску Google-авторизації.');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleAuthSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const email = loginEmail.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setLoginError('Вкажіть коректну електронну адресу.');
      return;
    }
    if (loginPassword.length < 8) {
      setLoginError('Пароль повинен містити щонайменше 8 символів.');
      return;
    }
    if (authMode === 'register' && loginName.trim().length < 2) {
      setLoginError('Введіть імʼя гравця (мінімум 2 символи).');
      return;
    }

    setLoginBusy(true);
    setLoginError(null);
    try {
      const endpoint = authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const body =
        authMode === 'register'
          ? { username: loginName.trim(), email, password: loginPassword }
          : { email, password: loginPassword };

      const res = await apiFetch(
        endpoint,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        false,
      );
      const data = (await res.json()) as {
        user?: UserSession;
        access_token?: string;
        error?: { message?: string };
      };
      if (res.ok && data.user) {
        if (data.access_token) setAccessToken(data.access_token);
        setUser(data.user);
        setLoginPassword('');
        setNewGameOpen(true);
        fetchHistory();
      } else if (data.error?.message) {
        setLoginError(data.error.message);
      }
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' }, false);
    setAccessToken(null);
    setUser(null);
    setGame(null);
    setPreviewFen(null);
    setActiveTab('coach');
    setNewGameOpen(false);
    setAdminUsers([]);
    setAuditLogs([]);
    setAdminActivity(null);
  };

  const createNewGame = useCallback(
    async (
      level: GameLevel,
      starterMode: StarterMode,
      mode: GameMode = selectedMode,
      playstyle: Playstyle = selectedPlaystyle,
    ) => {
      setCreatingGame(true);
      try {
        const payload: Record<string, unknown> = {
          level,
          starter_mode: starterMode,
          game_mode: mode,
          playstyle,
        };
        if (mode === 'custom') {
          payload.time_minutes = customTimeMins;
          payload.increment_sec = customIncrementSec;
          payload.custom_elo = customEloInput;
          if (customFenInput.trim()) payload.custom_fen = customFenInput.trim();
        }
        const res = await apiFetch('/api/games', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (res.ok) {
          const data = (await res.json()) as GameStateResponse;
          setGame(data);
          setPreviewFen(null);
          setActiveTab('coach');
          setCoachResponse(null);
          setCoachError(null);
          setHintMove(null);
          setGameOverDismissedForId(null);
          showNotice('info', data.starter_note);
          fetchHistory();
          refreshProgression();
        } else {
          const err = await res.json().catch(() => null);
          showNotice('error', err?.error?.message || 'Не вдалося створити партію.');
        }
      } finally {
        setCreatingGame(false);
      }
    },
    [
      selectedMode,
      selectedPlaystyle,
      customTimeMins,
      customIncrementSec,
      customEloInput,
      customFenInput,
      fetchHistory,
      refreshProgression,
      showNotice,
    ],
  );

  const handleResignGame = useCallback(async () => {
    if (!game || game.status !== 'active') return;
    const res = await apiFetch(`/api/games/${game.game_id}/resign`, { method: 'POST' });
    if (res.ok) {
      const data = (await res.json()) as GameStateResponse;
      setGame(data);
      fetchHistory();
      refreshProgression();
    }
  }, [game, fetchHistory, refreshProgression]);

  const handleAttemptMove = useCallback(
    async (from: string, to: string, promotion?: string) => {
      if (!game || moveBusy || previewFen) return;
      setMoveBusy(true);
      setHintMove(null);
      const uci = `${from}${to}${promotion ?? ''}`;

      if (wsConnected && sendMove(uci)) {
        return;
      }

      try {
        const res = await apiFetch(`/api/games/${game.game_id}/moves`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ move: uci }),
        });
        const data = await res.json();
        if (res.ok) {
          const moveData = data as MoveResponse;
          setGame(moveData);
          if (moveData.unlocked_achievements?.length) {
            showNotice('info', `Нове досягнення: ${moveData.unlocked_achievements[0].title}!`);
          }
          fetchHistory();
          refreshProgression();
        } else if (data.error) {
          showNotice('error', data.error.message);
        }
      } finally {
        setMoveBusy(false);
      }
    },
    [game, moveBusy, previewFen, wsConnected, sendMove, fetchHistory, refreshProgression, showNotice],
  );

  const handleAskCoach = useCallback(
    async (question: string): Promise<CoachResponse | null> => {
      setCoachLoading(true);
      setCoachError(null);
      try {
        const res = await apiFetch('/api/coach/explain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            game_id: game?.game_id ?? null,
            question,
            position: game?.fen ?? 'current',
            auto_fallback: autoFallback,
          }),
        });
        const data = await res.json();
        if (res.ok) {
          setCoachResponse(data as CoachResponse);
          refreshAdminTelemetry();
          return data as CoachResponse;
        } else {
          setCoachError(data as ErrorResponse);
          return null;
        }
      } finally {
        setCoachLoading(false);
      }
    },
    [game, autoFallback, refreshAdminTelemetry],
  );

  const handleRequestHint = useCallback(async () => {
    if (!game || game.status !== 'active') return;
    if (hintMove) {
      setHintMove(null);
      return;
    }
    setCoachLoading(true);
    setCoachError(null);
    try {
      const res = await apiFetch('/api/coach/hint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          game_id: game.game_id,
          auto_fallback: autoFallback,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        const hintRes = data as HintResponse;
        setGame((prev) => (prev ? { ...prev, engine_eval: hintRes.engine_eval } : prev));
        if (hintRes.hint_move) {
          setHintMove({
            from: hintRes.hint_move.from,
            to: hintRes.hint_move.to,
          });
        }
        setCoachResponse(hintRes.coach);
        refreshAdminTelemetry();
      } else {
        setCoachError(data as ErrorResponse);
      }
    } finally {
      setCoachLoading(false);
    }
  }, [game, hintMove, autoFallback, refreshAdminTelemetry]);

  const handleClearLogs = useCallback(async () => {
    const res = await apiFetch('/api/telemetry/logs', { method: 'DELETE' });
    if (res.ok) {
      const data = await res.json();
      setLogs(data.logs ?? []);
      if (data.usage) setUsage(data.usage);
      refreshAdminData();
    }
  }, [refreshAdminData]);

  const handleUpdateTokenLimit = useCallback(
    async (limit: number, resetPrimary?: boolean) => {
      const res = await apiFetch('/api/admin/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model_token_limit: limit, reset_active_model: resetPrimary }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.usage) setUsage(data.usage);
        showNotice('info', 'Налаштування ліміту токенів оновлено.');
        refreshAdminData();
      }
    },
    [showNotice, refreshAdminData],
  );

  const handleChangeUserRole = useCallback(
    async (userId: string, role: UserRole) => {
      const res = await apiFetch(`/api/admin/users/${encodeURIComponent(userId)}/role`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role }),
      });
      const data = await res.json();
      if (res.ok) {
        showNotice('info', `Роль користувача оновлено на ${role}.`);
        await refreshAdminData();
      } else {
        showNotice('error', data?.error?.message || 'Не вдалося змінити роль.');
      }
    },
    [refreshAdminData, showNotice],
  );

  const handleChangeUsageFilters = useCallback(
    (next: { period?: UsagePeriod; userId?: string; provider?: string }) => {
      const p = next.period ?? usagePeriod;
      const u = next.userId !== undefined ? next.userId : usageUserFilter;
      const pr = next.provider !== undefined ? next.provider : usageProviderFilter;
      if (next.period !== undefined) setUsagePeriod(next.period);
      if (next.userId !== undefined) setUsageUserFilter(next.userId);
      if (next.provider !== undefined) setUsageProviderFilter(next.provider);
      fetchUsageDashboard(p, u, pr);
    },
    [usagePeriod, usageUserFilter, usageProviderFilter, fetchUsageDashboard],
  );

  const handleSaveQuotas = useCallback(
    async (patch: Partial<UsageQuotaConfig>) => {
      const res = await apiFetch('/api/admin/usage/limits', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        showNotice('info', 'Ліміти та бюджети AI оновлено.');
        await refreshAdminData();
      } else {
        showNotice('error', 'Не вдалося оновити ліміти.');
      }
    },
    [refreshAdminData, showNotice],
  );

  const handleUpdateAiRouting = useCallback(
    async (patch: Partial<AiRoutingConfig>) => {
      const res = await apiFetch('/api/admin/ai-config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        const data = (await res.json()) as AiRoutingConfigResponse;
        setAiRouting(data);
        showNotice('info', 'Конфігурацію моделей оновлено без перезапуску.');
        refreshAdminTelemetry();
      } else {
        showNotice('error', 'Не вдалося оновити конфігурацію моделей.');
      }
    },
    [refreshAdminTelemetry, showNotice],
  );

  const handleResetCircuits = useCallback(async () => {
    const res = await apiFetch('/api/admin/ai-config/reset-circuits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    if (res.ok) {
      showNotice('info', 'Circuit Breaker стани скинуто.');
      await refreshAdminData();
    }
  }, [refreshAdminData, showNotice]);

  const tabs: Array<{ id: SidebarTab; label: string }> = [
    { id: 'coach', label: 'Партія' },
    { id: 'history', label: 'Історія' },
    ...(user?.role === 'admin' ? ([{ id: 'admin', label: 'Адмін-панель' }] as const) : []),
  ];

  const isGameOver = Boolean(game && game.status !== 'active');
  const showGameOverModal =
    isGameOver && game && gameOverDismissedForId !== game.game_id && !newGameOpen;

  const gameMistakes =
    game?.moves.filter(
      (m) => m.color === game.player_color && (m.quality === 'mistake' || m.quality === 'inaccuracy'),
    ).length ?? 0;
  const gameBlunders =
    game?.moves.filter((m) => m.color === game.player_color && m.quality === 'blunder').length ?? 0;

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0B0E14] text-[#E6E9EF] overflow-hidden">
      {/* Minimalist Top Bar */}
      <header className="h-14 px-6 border-b border-white/[0.08] bg-[#0F141E] flex items-center justify-between gap-6 shrink-0">
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            setZenMode(false);
          }}
          className="flex items-center gap-2 text-lg font-bold tracking-tight text-white font-display whitespace-nowrap shrink-0"
        >
          <svg
            viewBox="0 0 24 24"
            className="w-5 h-5 text-[#D4A359] shrink-0"
            fill="currentColor"
            aria-hidden="true"
          >
            <circle cx="12" cy="6.5" r="3" />
            <rect x="8.5" y="9.9" width="7" height="1.6" rx="0.8" />
            <path d="M9.6 11.9h4.8l1.7 5.6H7.9l1.7-5.6Z" />
            <rect x="6" y="18.2" width="12" height="2.6" rx="1" />
          </svg>
          <span>ChessMind</span>
        </a>

        <nav className="flex items-center gap-6 text-sm font-medium">
          {tabs.map((item) => {
            const isActive = !zenMode && activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  setZenMode(false);
                  if (item.id !== 'history') {
                    setPreviewFen(null);
                  }
                  if (item.id === 'history') {
                    fetchHistory();
                  }
                  if (item.id === 'admin') {
                    refreshAdminTelemetry();
                    refreshAdminData();
                  }
                }}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'border-[#D4A359] text-white'
                    : 'border-transparent text-slate-400 hover:text-white'
                }`}
              >
                {item.label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setZenMode((v) => !v)}
            className={`hidden sm:inline-block py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              zenMode
                ? 'border-[#D4A359] text-white'
                : 'border-transparent text-slate-400 hover:text-white'
            }`}
          >
            3D-сцена
          </button>
        </nav>

        <div className="flex items-center gap-3 shrink-0">
          {user && (
            <div className="hidden md:flex items-center gap-2 text-xs">
              <div className="text-right leading-tight">
                <div className="flex items-center justify-end gap-1.5">
                  <span className="font-semibold text-white">{user.username}</span>
                  {user.role === 'admin' && (
                    <span className="px-1.5 py-0.5 rounded bg-[#D4A359]/20 border border-[#D4A359]/45 text-[#D4A359] font-mono text-[10px] font-semibold tracking-wider">
                      ADMIN
                    </span>
                  )}
                </div>
                <div className="text-[11px] font-mono text-slate-400">{user.email}</div>
              </div>
            </div>
          )}

          <button
            type="button"
            disabled={!user}
            onClick={() => setNewGameOpen(true)}
            className="px-4 py-2 rounded-lg bg-[#D4A359] hover:bg-[#DFB26B] disabled:opacity-40 text-[#0B0E14] text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            Нова партія
          </button>
        </div>
      </header>

      {/* Main Split Workspace */}
      <main className="flex-1 min-h-0 flex flex-col lg:flex-row relative overflow-hidden">
        {/* Primary 3D Chessboard Stage */}
        <section className="flex-1 min-w-0 min-h-0 relative overflow-hidden">
          <ChessBoard3D
            gameId={game?.game_id}
            fen={previewFen || game?.fen || INITIAL_FEN}
            currentTurn={game?.current_turn || 'white'}
            playerColor={game?.player_color || 'white'}
            opponent={game?.opponent || 'maia'}
            starterNote={previewFen ? 'Режим перегляду історії партії' : game?.starter_note}
            isCheck={!previewFen && (game?.is_check || false)}
            lastMove={previewFen ? null : game?.last_move || null}
            hintMove={previewFen ? null : hintMove}
            disabled={!user || !game || moveBusy || game.status !== 'active' || Boolean(previewFen)}
            zenMode={zenMode}
            onToggleZenMode={() => setZenMode((v) => !v)}
            onAttemptMove={handleAttemptMove}
            onSelectPiece={setSelectedPiece}
            capturedWhite={game?.captured.white || []}
            capturedBlack={game?.captured.black || []}
            status={game?.status || 'active'}
          />

          {bannerNotice && (
            <div
              className={`absolute top-16 left-4 z-20 max-w-md rounded-lg px-3.5 py-2.5 text-xs border shadow-lg ${
                bannerNotice.kind === 'error'
                  ? 'bg-red-950/90 border-red-500/40 text-red-100'
                  : 'bg-[#121722]/95 border-[#D4A359]/40 text-slate-100'
              }`}
            >
              {bannerNotice.text}
            </div>
          )}
        </section>

        {/* Right Minimalist Sidebar */}
        {!zenMode && (
          <aside className="w-full lg:w-[430px] xl:w-[470px] h-[46vh] lg:h-full border-t lg:border-t-0 lg:border-l border-white/[0.08] bg-[#121722] flex flex-col min-h-0 shrink-0">
            <div className="px-4 py-2.5 border-b border-white/[0.07] flex items-center justify-between gap-2 text-[11px] text-slate-400 shrink-0">
              <div className="flex items-center gap-2 min-w-0 truncate">
                {user && (
                  <>
                    <span className="font-semibold text-white truncate">{user.username}</span>
                    {user.role === 'admin' && (
                      <span className="px-1.5 py-0.5 rounded bg-[#D4A359]/20 border border-[#D4A359]/40 text-[#D4A359] font-mono text-[10px] font-semibold tracking-wider shrink-0">
                        ADMIN
                      </span>
                    )}
                    <span className="text-slate-500 font-mono truncate">{user.email}</span>
                  </>
                )}
              </div>

              {user && (
                <div className="flex items-center gap-2 shrink-0">
                  {user.role === 'admin' && (
                    <span
                      className="text-emerald-400 flex items-center gap-1"
                      title="Розширені права доступу адміністратора"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Повний доступ</span>
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="text-slate-400 hover:text-white flex items-center gap-1 transition-colors"
                    title="Вийти"
                  >
                    <LogOut className="w-3 h-3" />
                    <span>Вийти</span>
                  </button>
                </div>
              )}
            </div>

            <div className="flex-1 min-h-0">
              {activeTab === 'coach' && (
                <CoachPanel
                  game={game}
                  selectedPiece={selectedPiece}
                  coachResponse={coachResponse}
                  coachError={coachError}
                  coachLoading={coachLoading}
                  autoFallback={autoFallback}
                  onToggleAutoFallback={setAutoFallback}
                  onAskCoach={handleAskCoach}
                  onRequestHint={handleRequestHint}
                  onResignGame={handleResignGame}
                  hintActive={Boolean(hintMove)}
                />
              )}

              {activeTab === 'history' && (
                <HistoryPanel
                  history={history}
                  loading={historyLoading}
                  onRefresh={fetchHistory}
                  onPreviewFen={setPreviewFen}
                />
              )}

              {activeTab === 'admin' && user?.role === 'admin' && (
                <AdminPanel
                  currentUser={user}
                  logs={logs}
                  usage={usage}
                  sseConnected={sseConnected}
                  filterRequestId={filterRequestId}
                  onChangeFilterRequestId={setFilterRequestId}
                  onClearLogs={handleClearLogs}
                  onUpdateTokenLimit={handleUpdateTokenLimit}
                  users={adminUsers}
                  primaryAdminEmail={primaryAdminEmail}
                  auditLogs={auditLogs}
                  activity={adminActivity}
                  onRefreshAdminData={refreshAdminData}
                  onChangeUserRole={handleChangeUserRole}
                  usageDashboard={usageDashboard}
                  usagePeriod={usagePeriod}
                  usageUserFilter={usageUserFilter}
                  usageProviderFilter={usageProviderFilter}
                  onChangeUsageFilters={handleChangeUsageFilters}
                  onSaveQuotas={handleSaveQuotas}
                  aiRouting={aiRouting}
                  onUpdateAiRouting={handleUpdateAiRouting}
                  onResetCircuits={handleResetCircuits}
                />
              )}
            </div>
          </aside>
        )}
      </main>

      {/* Step 1: Secure Authentication Modal (Google OAuth + Player Email/Password) */}
      {authChecked && !user && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-sm bg-[#121722] border border-white/15 rounded-xl p-6 shadow-2xl space-y-4">
            <div>
              <h1 className="text-lg font-semibold text-white">Вхід у ChessMind</h1>
              <p className="text-xs text-slate-400 mt-1">
                Авторизуйтеся через Google для миттєвого доступу або використайте акаунт гравця.
              </p>
            </div>

            {/* Verified Google OAuth */}
            <div className="space-y-2">
              <button
                type="button"
                disabled={loginBusy}
                onClick={handleGoogleSignIn}
                className="w-full py-2.5 px-4 rounded-lg bg-white hover:bg-slate-100 disabled:opacity-50 text-[#0B0E14] text-sm font-semibold transition-colors flex items-center justify-center gap-2.5"
              >
                <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                  />
                </svg>
                <span>Увійти через Google</span>
              </button>
              {!googleOAuthConfigured && googleCallbackUrl && (
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Для адміністратора та Google-входу додайте{' '}
                  <span className="font-mono text-slate-300">GOOGLE_CLIENT_ID</span> /{' '}
                  <span className="font-mono text-slate-300">GOOGLE_CLIENT_SECRET</span>. Callback:{' '}
                  <span className="font-mono text-slate-300 break-all">{googleCallbackUrl}</span>
                </p>
              )}
            </div>

            <div className="flex items-center gap-3 text-[11px] text-slate-500">
              <div className="flex-1 h-px bg-white/10" />
              <span>або Email і пароль</span>
              <div className="flex-1 h-px bg-white/10" />
            </div>

            <div className="grid grid-cols-2 gap-1 bg-[#0B0E14] border border-white/10 rounded-lg p-1 text-xs">
              <button
                type="button"
                onClick={() => {
                  setAuthMode('login');
                  setLoginError(null);
                }}
                className={`py-1.5 rounded-md font-medium transition-colors ${
                  authMode === 'login'
                    ? 'bg-[#1E2638] text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Вхід
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('register');
                  setLoginError(null);
                }}
                className={`py-1.5 rounded-md font-medium transition-colors ${
                  authMode === 'register'
                    ? 'bg-[#1E2638] text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Реєстрація
              </button>
            </div>

            <form onSubmit={handleAuthSubmit} className="space-y-3">
              {authMode === 'register' && (
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Імʼя гравця
                  </label>
                  <input
                    type="text"
                    required
                    value={loginName}
                    onChange={(e) => setLoginName(e.target.value)}
                    placeholder="Ваше імʼя"
                    className="w-full bg-[#0B0E14] border border-white/15 focus:border-[#D4A359] focus:outline-none rounded-lg px-3 py-2 text-sm text-white placeholder:text-slate-500"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Електронна пошта
                </label>
                <input
                  type="email"
                  required
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  placeholder="player@example.com"
                  className="w-full bg-[#0B0E14] border border-white/15 focus:border-[#D4A359] focus:outline-none rounded-lg px-3 py-2 text-sm text-white placeholder:text-slate-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Пароль
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder="Мінімум 8 символів"
                  className="w-full bg-[#0B0E14] border border-white/15 focus:border-[#D4A359] focus:outline-none rounded-lg px-3 py-2 text-sm text-white placeholder:text-slate-500"
                />
              </div>

              {loginError && <p className="text-xs text-red-400 leading-relaxed">{loginError}</p>}

              <button
                type="submit"
                disabled={loginBusy}
                className="w-full py-2.5 px-4 rounded-lg bg-[#D4A359] hover:bg-[#DFB26B] disabled:opacity-50 text-[#0B0E14] text-sm font-semibold transition-colors"
              >
                {loginBusy
                  ? 'Зачекайте...'
                  : authMode === 'register'
                    ? 'Створити акаунт'
                    : 'Увійти'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Step 2: Difficulty, Playstyle & Mode Setup Modal */}
      {user && newGameOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 overflow-y-auto">
          <div className="w-full max-w-lg bg-[#121722] border border-white/15 rounded-xl p-5 shadow-2xl space-y-4 my-4 max-h-[92vh] overflow-y-auto chessmind-scroll">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-white">
                  Нова партія · {user.username}
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Оберіть складність, режим гри та стиль суперника.
                </p>
              </div>
              <div className="text-right text-[11px] font-mono shrink-0">
                <div className="text-[#D4A359] font-semibold">
                  Рівень {user.xp_level ?? 1} · {user.xp ?? 0} XP
                </div>
                <div className="text-slate-400">
                  Elo {user.adaptive_elo} · Серія {user.win_streak ?? 0}
                </div>
              </div>
            </div>

            {user.daily_challenge && (
              <div className="rounded-lg bg-[#0B0E14] border border-white/10 px-3 py-2 text-[11px] flex items-center justify-between gap-2">
                <span className="text-slate-300 truncate">{user.daily_challenge.title}</span>
                <span className="font-mono text-[#D4A359] shrink-0">
                  {user.daily_challenge.completed
                    ? `Виконано (+${user.daily_challenge.reward_xp} XP)`
                    : `${user.daily_challenge.progress}/${user.daily_challenge.target}`}
                </span>
              </div>
            )}

            {/* 4 Difficulty Levels */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {LEVEL_CARDS.map((lvl) => {
                const isRec = user.recommended_level === lvl.id;
                return (
                  <button
                    key={lvl.id}
                    type="button"
                    onClick={() => setSelectedLevel(lvl.id)}
                    className={`px-3 py-2.5 rounded-lg text-left border transition-colors ${
                      selectedLevel === lvl.id
                        ? 'bg-[#D4A359]/15 border-[#D4A359] text-white'
                        : 'bg-[#0B0E14] border-white/10 text-slate-300 hover:text-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold">{lvl.title}</span>
                      <span className="text-[10px] font-mono text-[#D4A359]">
                        {isRec ? `Реком. · ${lvl.elo}` : lvl.elo}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5 leading-snug">{lvl.desc}</div>
                  </button>
                );
              })}
            </div>

            {/* Game Modes */}
            <div>
              <div className="text-xs font-medium text-slate-300 mb-1.5">Режим гри</div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {GAME_MODE_OPTIONS.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setSelectedMode(m.id)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium border transition-colors ${
                      selectedMode === m.id
                        ? 'bg-[#D4A359]/15 border-[#D4A359] text-white'
                        : 'bg-[#0B0E14] border-white/10 text-slate-400 hover:text-white'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            {selectedMode === 'custom' && (
              <div className="grid grid-cols-3 gap-2 bg-[#0B0E14] border border-white/10 rounded-lg p-3 text-xs">
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400">Хвилин</span>
                  <input
                    type="number"
                    min={1}
                    max={90}
                    value={customTimeMins}
                    onChange={(e) => setCustomTimeMins(Number(e.target.value) || 5)}
                    className="w-full bg-[#121722] border border-white/10 rounded px-2 py-1 text-white font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400">Інкремент (с)</span>
                  <input
                    type="number"
                    min={0}
                    max={60}
                    value={customIncrementSec}
                    onChange={(e) => setCustomIncrementSec(Number(e.target.value) || 0)}
                    className="w-full bg-[#121722] border border-white/10 rounded px-2 py-1 text-white font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400">Elo рушія</span>
                  <input
                    type="number"
                    min={800}
                    max={2800}
                    step={50}
                    value={customEloInput}
                    onChange={(e) => setCustomEloInput(Number(e.target.value) || 1500)}
                    className="w-full bg-[#121722] border border-white/10 rounded px-2 py-1 text-white font-mono"
                  />
                </label>
                <label className="col-span-3 space-y-1">
                  <span className="text-[11px] text-slate-400">Власний FEN (опційно)</span>
                  <input
                    type="text"
                    value={customFenInput}
                    onChange={(e) => setCustomFenInput(e.target.value)}
                    placeholder="Залиште порожнім для стандартної позиції"
                    className="w-full bg-[#121722] border border-white/10 rounded px-2 py-1 text-white font-mono text-[11px]"
                  />
                </label>
              </div>
            )}

            {/* Opponent Playstyle */}
            <div>
              <div className="text-xs font-medium text-slate-300 mb-1.5">Стиль суперника</div>
              <div className="grid grid-cols-3 gap-1.5">
                {PLAYSTYLE_OPTIONS.map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => setSelectedPlaystyle(st.id)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium border transition-colors ${
                      selectedPlaystyle === st.id
                        ? 'bg-[#D4A359]/15 border-[#D4A359] text-white'
                        : 'bg-[#0B0E14] border-white/10 text-slate-400 hover:text-white'
                    }`}
                  >
                    {st.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="text-xs font-medium text-slate-300 mb-1.5">Хто ходить першим</div>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'random', label: 'Випадково', icon: true },
                    { id: 'white', label: 'Я (Білі)', icon: false },
                    { id: 'black', label: 'Суперник', icon: false },
                  ] as const
                ).map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => setSelectedStarter(st.id)}
                    className={`px-3 py-2 rounded-lg text-xs font-medium border transition-colors flex items-center justify-center gap-1.5 ${
                      selectedStarter === st.id
                        ? 'bg-[#D4A359]/15 border-[#D4A359] text-white'
                        : 'bg-[#0B0E14] border-white/10 text-slate-400 hover:text-white'
                    }`}
                  >
                    {st.icon && <Shuffle className="w-3.5 h-3.5 text-[#D4A359]" />}
                    <span>{st.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              {game && (
                <button
                  type="button"
                  onClick={() => setNewGameOpen(false)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-300 hover:bg-white/5 transition-colors"
                >
                  Скасувати
                </button>
              )}
              <button
                type="button"
                disabled={creatingGame}
                onClick={async () => {
                  await createNewGame(selectedLevel, selectedStarter, selectedMode, selectedPlaystyle);
                  setNewGameOpen(false);
                }}
                className="px-5 py-2.5 rounded-lg bg-[#D4A359] hover:bg-[#DFB26B] disabled:opacity-50 text-[#0B0E14] text-xs font-semibold transition-colors"
              >
                {creatingGame ? 'Запуск...' : 'Почати партію'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* End-of-Game Modal (Victory / Defeat / Draw) */}
      {showGameOverModal && game && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/65 p-4">
          <div className="w-full max-w-sm bg-[#121722] border border-white/15 rounded-xl p-6 shadow-2xl space-y-4 text-center">
            <Trophy
              className={`w-9 h-9 mx-auto ${
                game.winner === game.player_color
                  ? 'text-[#D4A359]'
                  : game.winner === 'draw'
                    ? 'text-slate-300'
                    : 'text-red-400'
              }`}
            />
            <div>
              <h2 className="text-lg font-bold text-white">
                {game.winner === 'draw'
                  ? 'Нічия!'
                  : game.winner === game.player_color
                    ? 'Перемога!'
                    : 'Партію завершено'}
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                {game.status === 'checkmate'
                  ? game.winner === game.player_color
                    ? 'Ви поставили мат супернику.'
                    : 'Суперник поставив мат.'
                  : 'Пат або нічия за правилами шахів.'}
              </p>
            </div>

            <div className="grid grid-cols-3 gap-2 text-xs bg-[#0B0E14] border border-white/[0.08] rounded-lg p-3 tabular-nums">
              <div>
                <div className="text-[11px] text-slate-400">Ходів</div>
                <div className="font-mono font-semibold text-white mt-0.5">{game.moves.length}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">Неточності</div>
                <div className="font-mono font-semibold text-amber-300 mt-0.5">{gameMistakes}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">Грубі</div>
                <div className="font-mono font-semibold text-red-400 mt-0.5">{gameBlunders}</div>
              </div>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setGameOverDismissedForId(game.game_id);
                  setActiveTab('history');
                  fetchHistory();
                }}
                className="flex-1 py-2.5 px-3 rounded-lg bg-[#1A2130] hover:bg-[#232D42] border border-white/10 text-xs font-medium text-white transition-colors"
              >
                Історія та розбір
              </button>
              <button
                type="button"
                onClick={() => {
                  setGameOverDismissedForId(game.game_id);
                  setNewGameOpen(true);
                }}
                className="flex-1 py-2.5 px-3 rounded-lg bg-[#D4A359] hover:bg-[#DFB26B] text-[#0B0E14] text-xs font-semibold transition-colors"
              >
                Нова партія
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
