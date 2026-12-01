import type { Chess } from 'chess.js';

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

export type TelemetryLevel = 'INFO' | 'WARNING' | 'ERROR';
export type TelemetryComponent =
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

export interface TelemetryLogEntry {
  id: string;
  timestamp: string;
  level: TelemetryLevel;
  request_id: string;
  message: string;
  formatted: string;
  component: TelemetryComponent;
  method?: string;
  path?: string;
  status_code?: number;
  duration_ms?: number;
}

export interface UserAccount {
  user_id: string;
  email: string;
  username: string;
  role: UserRole;
  is_admin: boolean;
  auth_provider: AuthProvider;
  email_verified: boolean;
  google_sub?: string;
  avatar_url?: string;
  password_hash?: string;
  adaptive_elo: number;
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
  created_at: string;
  last_login_at: string;
}

export interface PublicUserDTO {
  user_id: string;
  email: string;
  username: string;
  role: UserRole;
  is_admin: boolean;
  auth_provider: AuthProvider;
  email_verified: boolean;
  avatar_url?: string;
  adaptive_elo: number;
  games_played: number;
  wins: number;
  losses: number;
  draws: number;
  xp: number;
  xp_level: number;
  win_streak: number;
  best_win_streak: number;
  achievements: UserAchievement[];
  daily_challenge: DailyChallengeProgress;
  recommended_level: GameLevel;
  created_at: string;
  last_login_at: string;
}

export interface RefreshTokenRecord {
  token_id: string;
  user_id: string;
  token_hash: string;
  expires_at: number;
  revoked: boolean;
  created_at: string;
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

export interface PuzzleMeta {
  puzzle_id: string;
  title: string;
  theme: string;
  goal: string;
  solution_uci: string[];
  solved: boolean;
}

export interface StoredGame {
  game_id: string;
  owner_id: string;
  username: string;
  level: GameLevel;
  game_mode: GameMode;
  playstyle: Playstyle;
  resolved_playstyle: ResolvedPlaystyle;
  opponent: GameOpponent;
  engine_label: string;
  adaptive_elo: number;
  custom_elo?: number | null;
  player_color: TurnColor;
  starter_mode: StarterMode;
  starter_note: string;
  chess: Chess;
  moves: MoveRecord[];
  captured: {
    white: string[];
    black: string[];
  };
  last_move: { from: string; to: string } | null;
  engine_eval: EngineEvalSnapshot | null;
  last_player_feedback: LiveMoveFeedback | null;
  time_control: TimeControl | null;
  clocks: { white_ms: number; black_ms: number } | null;
  last_clock_tick_at: number | null;
  survival_lives: number | null;
  puzzle_meta: PuzzleMeta | null;
  challenge_title?: string | null;
  position_counts: Record<string, number>;
  resigned_winner?: TurnColor | null;
  timeout_winner?: TurnColor | null;
  survival_failed?: boolean;
  created_at: string;
  finished_at?: string;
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

export interface StoredAnalysisJob {
  job_id: string;
  game_id: string;
  owner_id: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  retry_count?: number;
  error?: string | null;
  created_at?: string;
  updated_at?: string;
  completed_at?: string | null;
  result?: GameAnalysisResult;
}

export interface CoachStructuredOutput {
  answer: string;
  suggestion: string;
  has_enough_data: boolean;
  missing_information: string[];
}

export interface ProviderRequest {
  question: string;
  position: string;
  request_id: string;
  fen: string;
  mode?: 'explain' | 'hint';
  bestmove_san?: string | null;
  level?: GameLevel;
  playstyle?: ResolvedPlaystyle;
  game_mode?: GameMode;
  player_color?: TurnColor;
  move_history?: string[];
  legal_sample?: string[];
  stockfish_eval?: EngineEvalSnapshot | null;
  auto_fallback?: boolean;
  simulate_error?: 'none' | 'timeout' | 'rate_limit' | 'unavailable';
  user_id?: string;
}

export interface ProviderResult {
  output: CoachStructuredOutput;
  provider: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  cost: number;
  fallback_used?: boolean;
  fallback_reason?: string | null;
  retry_count?: number;
  switched_from_model?: string | null;
}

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

