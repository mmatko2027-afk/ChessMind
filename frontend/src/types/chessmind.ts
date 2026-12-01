export type UserRole = 'admin' | 'player';
export type AuthProvider = 'google' | 'local';
export type GameLevel = 'beginner' | 'intermediate' | 'advanced' | 'expert';
export type Playstyle =
  | 'balanced'
  | 'aggressive'
  | 'defensive'
  | 'tactical'
  | 'positional'
  | 'random';
export type ResolvedPlaystyle = Exclude<Playstyle, 'random'>;
export type GameMode =
  | 'classic'
  | 'blitz'
  | 'rapid'
  | 'puzzle'
  | 'survival'
  | 'training'
  | 'challenge'
  | 'custom';
export type GameOpponent = 'stockfish' | 'maia' | 'human';
export type StarterMode = 'random' | 'white' | 'black';
export type TurnColor = 'white' | 'black';
export type MoveQuality = 'best' | 'good' | 'inaccuracy' | 'mistake' | 'blunder';

export interface TimeControl {
  initial_sec: number;
  increment_sec: number;
  label: string;
}

export interface UserAchievement {
  id: string;
  title: string;
  description: string;
  unlocked_at: string;
}

export interface DailyChallengeProgress {
  date: string;
  title: string;
  target: number;
  progress: number;
  completed: boolean;
  reward_xp: number;
}

export interface PuzzleMeta {
  puzzle_id: string;
  title: string;
  theme: string;
  goal: string;
  solution_uci: string[];
  solved: boolean;
}

export interface UserSession {
  user_id: string;
  username: string;
  email: string;
  role: UserRole;
  is_admin: boolean;
  auth_provider: AuthProvider;
  email_verified: boolean;
  avatar_url?: string;
  adaptive_elo: number;
  created_at: string;
  last_login_at: string;
  games_played: number;
  wins?: number;
  losses?: number;
  draws?: number;
  xp?: number;
  xp_level?: number;
  win_streak?: number;
  best_win_streak?: number;
  achievements?: UserAchievement[];
  daily_challenge?: DailyChallengeProgress;
  recommended_level?: GameLevel;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  actor_id: string;
  actor_email: string;
  actor_name: string;
  action: string;
  target_id?: string;
  details: string;
  request_id: string;
}

export interface AdminActivitySummary {
  total_users: number;
  total_games: number;
  completed_games: number;
  active_games: number;
  total_moves: number;
  by_level: Record<string, number>;
  recent_games: GameHistoryItem[];
}

export interface GameCreateRequest {
  level: GameLevel;
  game_mode?: GameMode;
  playstyle?: Playstyle;
  starter_mode?: StarterMode;
  custom_fen?: string;
  custom_elo?: number;
  time_minutes?: number;
  increment_sec?: number;
}

export interface MoveRecord {
  ply: number;
  san: string;
  uci: string;
  from: string;
  to: string;
  color: TurnColor;
  piece: string;
  captured?: string;
  fen: string;
  timestamp: string;
  engine?: string;
  eval_cp?: number | null;
  mate?: number | null;
  bestmove?: string | null;
  quality?: MoveQuality;
  cp_loss?: number;
  mistake_note?: string | null;
}

export interface LiveMoveFeedback {
  ply: number;
  move: string;
  quality: MoveQuality;
  cp_loss: number;
  bestmove: string | null;
  note: string;
}

export interface EngineEvalSnapshot {
  evaluation: number | null;
  mate: number | null;
  bestmove: string | null;
  depth: number | null;
  source: string;
}

export interface GameStateResponse {
  game_id: string;
  status: 'active' | 'checkmate' | 'stalemate' | 'draw' | 'resigned' | 'timeout' | 'survival_over';
  level: GameLevel;
  game_mode?: GameMode;
  playstyle?: Playstyle;
  resolved_playstyle?: ResolvedPlaystyle;
  opponent: GameOpponent;
  engine_label?: string;
  adaptive_elo?: number;
  custom_elo?: number | null;
  player_color: TurnColor;
  starter_mode: StarterMode;
  starter_note: string;
  current_turn: TurnColor;
  fen: string;
  is_check: boolean;
  is_checkmate: boolean;
  is_draw: boolean;
  winner: TurnColor | 'draw' | null;
  moves: MoveRecord[];
  captured: {
    white: string[];
    black: string[];
  };
  last_move: { from: string; to: string } | null;
  engine_eval?: EngineEvalSnapshot | null;
  last_player_feedback?: LiveMoveFeedback | null;
  time_control?: TimeControl | null;
  clocks?: { white_ms: number; black_ms: number } | null;
  survival_lives?: number | null;
  puzzle_meta?: PuzzleMeta | null;
  challenge_title?: string | null;
}

export interface MoveResponse extends GameStateResponse {
  move: string;
  computer_move: string | null;
  computer_engine?: string | null;
  xp_awarded?: number;
  unlocked_achievements?: Array<{ id: string; title: string; description: string }>;
}

export interface GameHistoryItem {
  game_id: string;
  owner_id: string;
  username: string;
  level: GameLevel;
  game_mode?: GameMode;
  playstyle?: ResolvedPlaystyle;
  status: 'active' | 'checkmate' | 'stalemate' | 'draw' | 'resigned' | 'timeout' | 'survival_over';
  winner: TurnColor | 'draw' | null;
  player_color: TurnColor;
  moves_count: number;
  mistakes_count: number;
  blunders_count: number;
  accuracy_pct?: number;
  adaptive_elo_after?: number;
  xp_awarded?: number;
  created_at: string;
  finished_at?: string;
  fen: string;
  moves: MoveRecord[];
}

export interface CoachRequest {
  game_id?: string | null;
  question: string;
  position: string;
  auto_fallback?: boolean;
  simulate_error?: 'none' | 'timeout' | 'rate_limit' | 'unavailable';
}

export interface CoachResponse {
  answer: string;
  suggestion: string;
  request_id: string;
  has_enough_data: boolean;
  missing_information: string[];
  provider?: string;
  model?: string;
  fallback_used?: boolean;
  fallback_reason?: string | null;
  latency_ms?: number;
  input_tokens?: number;
  output_tokens?: number;
  cost?: number;
  stockfish_hint?: string | null;
}

export interface HintResponse {
  hint_move: {
    from: string;
    to: string;
    uci: string;
    san: string | null;
  } | null;
  engine_eval: EngineEvalSnapshot;
  coach: CoachResponse;
}

export interface TranscribeResponse {
  text: string;
  request_id: string;
  provider: string;
  model: string;
  latency_ms: number;
}

export interface SpeakResponse {
  audio_base64: string | null;
  mime_type: string;
  fallback_tts: boolean;
  text: string;
  request_id: string;
  provider: string;
  model: string;
  latency_ms: number;
}

export type MistakeCategory =
  | 'missed_tactic'
  | 'hanging_piece'
  | 'king_safety'
  | 'endgame_error'
  | 'opening_inaccuracy'
  | 'positional_error';

export interface AnalysisMistake {
  ply: number;
  move: string;
  severity: 'inaccuracy' | 'mistake' | 'blunder';
  category?: MistakeCategory;
  best_alternative?: string | null;
  cp_loss?: number;
  note: string;
}

export interface AnalyzedMoveEntry {
  ply: number;
  san: string;
  uci: string;
  color: TurnColor;
  eval_cp: number;
  bestmove_uci: string | null;
  bestmove_san: string | null;
  cp_loss: number;
  quality: MoveQuality;
  category?: MistakeCategory | null;
  note: string;
}

export interface GameAnalysisResult {
  summary: string;
  pgn: string;
  accuracy_pct: number;
  opponent_accuracy_pct: number;
  phase_accuracy: {
    opening: number;
    middlegame: number;
    endgame: number;
  };
  counts: {
    best: number;
    good: number;
    inaccuracy: number;
    mistake: number;
    blunder: number;
  };
  analyzed_moves: AnalyzedMoveEntry[];
  mistakes: AnalysisMistake[];
  recommendations: string[];
}

export interface AnalysisJobResponse {
  job_id: string;
  game_id: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  retry_count?: number;
  error?: string | null;
  created_at?: string;
  completed_at?: string | null;
  result?: GameAnalysisResult;
}

export interface HealthResponse {
  status: string;
  version: string;
  provider: string;
  model: string;
  fallback_model?: string;
  mode: string;
  storage: string;
  extra: {
    chess_engine: string;
    stockfish_api: string;
    maia_engine: string;
    voice_models: string;
  };
  uptime_s: number;
}

export interface ErrorDetail {
  kind: string;
  message: string;
  retryable: boolean;
  request_id: string;
}

export interface ErrorResponse {
  error: ErrorDetail;
}

export type TelemetryLevel = 'INFO' | 'WARNING' | 'ERROR';

export interface TelemetryLogEntry {
  id: string;
  timestamp: string;
  level: TelemetryLevel;
  request_id: string;
  message: string;
  formatted: string;
  component:
    | 'api'
    | 'auth'
    | 'service'
    | 'orchestration'
    | 'storage'
    | 'engine'
    | 'stockfish'
    | 'maia'
    | 'voice'
    | 'startup'
    | 'rbac';
  method?: string;
  path?: string;
  status_code?: number;
  duration_ms?: number;
}

export interface ModelUsageBreakdown {
  requests: number;
  input_tokens: number;
  output_tokens: number;
  cost: number;
}

export interface AiUsageMetrics {
  usage_date: string;
  request_count: number;
  total_cost: number;
  input_tokens: number;
  output_tokens: number;
  daily_ai_request_limit: number;
  daily_ai_budget: number;
  avg_latency_ms: number;
  total_http_requests: number;
  error_count: number;
  active_model: string;
  primary_model: string;
  fallback_model: string;
  model_token_limit: number;
  fallback_triggered_count: number;
  by_model: Record<string, ModelUsageBreakdown>;
}

export interface ApiExchangeLog {
  id: string;
  timestamp: string;
  method: string;
  path: string;
  status: number;
  request_id: string;
  duration_ms: number;
  request_body: unknown;
  response_body: unknown;
}

export type WsClientMessage =
  | { type: 'subscribe'; game_id: string }
  | { type: 'sync' }
  | { type: 'make_move'; move: string };

export type WsServerMessage =
  | { type: 'game_state'; payload: GameStateResponse }
  | { type: 'move_applied'; payload: MoveResponse }
  | { type: 'error'; payload: ErrorResponse['error'] };

export type UsagePeriod = 'today' | 'week' | 'month' | 'all';
export type AiTaskType = 'text' | 'voice' | 'stt' | 'tts' | 'analysis';

export interface UsageQuotaConfig {
  daily_request_limit: number;
  daily_budget_usd: number;
  monthly_request_limit: number;
  monthly_budget_usd: number;
  model_token_limit: number;
}

export interface AiUsageEvent {
  id: string;
  timestamp: string;
  user_id: string;
  user_email?: string;
  username?: string;
  provider: string;
  model: string;
  task_type: AiTaskType;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  cost: number;
  latency_ms: number;
  success: boolean;
  error_kind?: string | null;
  retry_count: number;
  switched_from_model?: string | null;
  fallback_used: boolean;
  request_id: string;
}

export interface AiUsageDashboardResponse {
  period: UsagePeriod;
  filters: {
    user_id: string | null;
    provider: string | null;
  };
  quotas: UsageQuotaConfig;
  quota_status: {
    daily_requests_used: number;
    daily_requests_remaining: number;
    daily_cost_used: number;
    daily_budget_remaining: number;
    monthly_requests_used: number;
    monthly_requests_remaining: number;
    monthly_cost_used: number;
    monthly_budget_remaining: number;
  };
  summary: {
    requests: number;
    successful_requests: number;
    error_count: number;
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
    total_cost: number;
    avg_latency_ms: number;
    retry_count: number;
    switch_count: number;
  };
  by_model: Array<{
    model: string;
    provider: string;
    requests: number;
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
    cost: number;
    errors: number;
    retries: number;
    switches_to_model: number;
    avg_latency_ms: number;
  }>;
  by_provider: Array<{
    provider: string;
    requests: number;
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
    cost: number;
    errors: number;
    avg_latency_ms: number;
  }>;
  by_user: Array<{
    user_id: string;
    username: string;
    email: string;
    requests: number;
    total_tokens: number;
    cost: number;
    errors: number;
  }>;
  available_providers: string[];
  recent_events: AiUsageEvent[];
}

export interface AiRoutingConfig {
  primary_provider: string;
  primary_model: string;
  fallback_provider: string;
  fallback_model: string;
  secondary_fallbacks: Array<{ provider: string; model: string }>;
  fallback_enabled: boolean;
  allow_local_fallback: boolean;
  max_retries: number;
  timeout_ms: number;
  circuit_breaker_threshold: number;
  circuit_breaker_cooldown_ms: number;
}

export interface ProviderCapability {
  name: string;
  configured: boolean;
  default_model: string;
  supported_tasks: AiTaskType[];
}

export interface CircuitBreakerRecord {
  key: string;
  state: 'closed' | 'open' | 'half-open';
  failureCount: number;
  lastError: string | null;
  openedAt: number | null;
  nextAttemptAt: number | null;
}

export interface AiRoutingConfigResponse {
  config: AiRoutingConfig;
  providers: ProviderCapability[];
  circuits: CircuitBreakerRecord[];
}


