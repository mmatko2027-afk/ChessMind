import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PRIMARY_ADMIN_EMAIL, PRIMARY_ADMIN_NAME, ROOT_DIR } from '../config/settings.ts';
import type {
  AuditLogEntry,
  GameHistoryItem,
  PublicUserDTO,
  RefreshTokenRecord,
  UserAccount,
  UserRole,
} from '../types.ts';

interface PersistedData {
  users: Record<string, UserAccount>;
  refreshTokens: Record<string, RefreshTokenRecord>;
  auditLogs: AuditLogEntry[];
  history: GameHistoryItem[];
}

const DEFAULT_STORE_PATH = path.join(ROOT_DIR, 'data', 'chessmind_store.json');

class ChessMindStore {
  private storePath: string = DEFAULT_STORE_PATH;
  private data: PersistedData = {
    users: {},
    refreshTokens: {},
    auditLogs: [],
    history: [],
  };

  constructor(initialPath?: string) {
    if (initialPath) {
      this.storePath = initialPath;
    }
    this.loadFromDisk();
  }

  public configurePathForTest(customPath: string) {
    this.storePath = customPath;
    this.data = {
      users: {},
      refreshTokens: {},
      auditLogs: [],
      history: [],
    };
    this.loadFromDisk();
  }

  private loadFromDisk() {
    try {
      if (fs.existsSync(this.storePath)) {
        const raw = JSON.parse(fs.readFileSync(this.storePath, 'utf-8')) as Partial<PersistedData>;
        this.data = {
          users: raw.users && typeof raw.users === 'object' ? raw.users : {},
          refreshTokens:
            raw.refreshTokens && typeof raw.refreshTokens === 'object' ? raw.refreshTokens : {},
          auditLogs: Array.isArray(raw.auditLogs) ? raw.auditLogs : [],
          history: Array.isArray(raw.history) ? raw.history : [],
        };
      }
    } catch {
      this.data = { users: {}, refreshTokens: {}, auditLogs: [], history: [] };
    }
  }

  private saveToDisk() {
    try {
      const dir = path.dirname(this.storePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.storePath, JSON.stringify(this.data, null, 2), 'utf-8');
    } catch {
      // Ignore ephemeral filesystem write errors
    }
  }

  private getRecommendedLevel(elo: number): 'beginner' | 'intermediate' | 'advanced' | 'expert' {
    if (elo < 1100) return 'beginner';
    if (elo < 1750) return 'intermediate';
    if (elo < 2150) return 'advanced';
    return 'expert';
  }

  private defaultDailyChallenge(dateStr = new Date().toISOString().slice(0, 10)) {
    return {
      date: dateStr,
      title: 'Зіграйте 10 якісних ходів або здобудьте перемогу сьогодні',
      target: 10,
      progress: 0,
      completed: false,
      reward_xp: 120,
    };
  }

  public toPublicUser(user: UserAccount): PublicUserDTO {
    const today = new Date().toISOString().slice(0, 10);
    const daily =
      user.daily_challenge && user.daily_challenge.date === today
        ? user.daily_challenge
        : this.defaultDailyChallenge(today);
    const xp = user.xp ?? 0;
    const xpLevel = Math.max(1, Math.floor(Math.sqrt(xp / 100)) + 1);
    return {
      user_id: user.user_id,
      email: user.email,
      username: user.username,
      role: user.role,
      is_admin: user.role === 'admin',
      auth_provider: user.auth_provider,
      email_verified: user.email_verified,
      avatar_url: user.avatar_url,
      adaptive_elo: user.adaptive_elo,
      games_played: user.games_played,
      wins: user.wins ?? 0,
      losses: user.losses ?? 0,
      draws: user.draws ?? 0,
      xp,
      xp_level: xpLevel,
      win_streak: user.win_streak ?? 0,
      best_win_streak: user.best_win_streak ?? 0,
      achievements: Array.isArray(user.achievements) ? user.achievements : [],
      daily_challenge: daily,
      recommended_level: this.getRecommendedLevel(user.adaptive_elo),
      created_at: user.created_at,
      last_login_at: user.last_login_at,
    };
  }

  public findUserById(userId: string): UserAccount | null {
    return this.data.users[userId] ?? null;
  }

  public findUserByEmail(email: string): UserAccount | null {
    const normalized = email.trim().toLowerCase();
    for (const user of Object.values(this.data.users)) {
      if (user.email.toLowerCase() === normalized) {
        return user;
      }
    }
    return null;
  }

  public upsertGoogleUser(identity: {
    sub: string;
    email: string;
    email_verified: boolean;
    name?: string;
    picture?: string;
  }): UserAccount {
    const email = identity.email.trim().toLowerCase();
    const isPrimaryAdmin = email === PRIMARY_ADMIN_EMAIL && identity.email_verified;
    const now = new Date().toISOString();

    let existing = this.findUserByEmail(email);
    if (!existing) {
      const userId = `usr-${crypto.createHash('sha1').update(email).digest('hex').slice(0, 10)}`;
      const role: UserRole = isPrimaryAdmin ? 'admin' : 'player';
      const displayName = isPrimaryAdmin
        ? PRIMARY_ADMIN_NAME
        : (identity.name || email.split('@')[0] || 'Гравець').trim().slice(0, 40);

      existing = {
        user_id: userId,
        email,
        username: displayName,
        role,
        is_admin: role === 'admin',
        auth_provider: 'google',
        email_verified: identity.email_verified,
        google_sub: identity.sub,
        avatar_url: identity.picture,
        adaptive_elo: 1350,
        games_played: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        xp: 0,
        xp_level: 1,
        win_streak: 0,
        best_win_streak: 0,
        achievements: [],
        daily_challenge: this.defaultDailyChallenge(now.slice(0, 10)),
        created_at: now,
        last_login_at: now,
      };
      this.data.users[userId] = existing;
    } else {
      existing.auth_provider = 'google';
      existing.google_sub = identity.sub;
      existing.email_verified = identity.email_verified;
      if (identity.picture) existing.avatar_url = identity.picture;
      if (isPrimaryAdmin) {
        existing.role = 'admin';
        existing.is_admin = true;
        existing.username = PRIMARY_ADMIN_NAME;
      } else {
        existing.is_admin = existing.role === 'admin';
      }
      existing.last_login_at = now;
    }

    this.saveToDisk();
    return existing;
  }

  public createLocalUser(params: {
    email: string;
    username: string;
    passwordHash: string;
  }): UserAccount {
    const email = params.email.trim().toLowerCase();
    const now = new Date().toISOString();
    const userId = `usr-${crypto.createHash('sha1').update(email).digest('hex').slice(0, 10)}`;

    // Local accounts are strictly 'player' and never elevated to admin
    const user: UserAccount = {
      user_id: userId,
      email,
      username: params.username.trim().slice(0, 40),
      role: 'player',
      is_admin: false,
      auth_provider: 'local',
      email_verified: false,
      password_hash: params.passwordHash,
      adaptive_elo: 1350,
      games_played: 0,
      wins: 0,
      losses: 0,
      draws: 0,
      xp: 0,
      xp_level: 1,
      win_streak: 0,
      best_win_streak: 0,
      achievements: [],
      daily_challenge: this.defaultDailyChallenge(now.slice(0, 10)),
      created_at: now,
      last_login_at: now,
    };
    this.data.users[userId] = user;
    this.saveToDisk();
    return user;
  }

  public upsertConfiguredAdmin(): UserAccount {
    const now = new Date().toISOString();
    let admin = this.findUserByEmail(PRIMARY_ADMIN_EMAIL);

    if (!admin) {
      const userId = `usr-${crypto.createHash('sha1').update(PRIMARY_ADMIN_EMAIL).digest('hex').slice(0, 10)}`;
      admin = {
        user_id: userId,
        email: PRIMARY_ADMIN_EMAIL,
        username: PRIMARY_ADMIN_NAME,
        role: 'admin',
        is_admin: true,
        auth_provider: 'local',
        email_verified: false,
        adaptive_elo: 1350,
        games_played: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        xp: 0,
        xp_level: 1,
        win_streak: 0,
        best_win_streak: 0,
        achievements: [],
        daily_challenge: this.defaultDailyChallenge(now.slice(0, 10)),
        created_at: now,
        last_login_at: now,
      };
      this.data.users[userId] = admin;
    } else {
      admin.username = PRIMARY_ADMIN_NAME;
      admin.role = 'admin';
      admin.is_admin = true;
      admin.auth_provider = 'local';
      admin.email_verified = false;
      admin.last_login_at = now;
    }

    this.saveToDisk();
    return admin;
  }

  public touchUserLogin(userId: string) {
    const user = this.data.users[userId];
    if (user) {
      user.last_login_at = new Date().toISOString();
      this.saveToDisk();
    }
  }

  public updateUserStats(userId: string, adaptiveElo: number, gamesPlayedDelta = 0) {
    const user = this.data.users[userId];
    if (user) {
      user.adaptive_elo = adaptiveElo;
      user.games_played += gamesPlayedDelta;
      this.saveToDisk();
    }
  }

  public awardProgress(
    userId: string,
    params: {
      xpDelta?: number;
      qualityMoveIncrement?: number;
      outcome?: 'win' | 'loss' | 'draw' | null;
      level?: 'beginner' | 'intermediate' | 'advanced' | 'expert';
      blundersInGame?: number;
      puzzleSolved?: boolean;
      movesInGame?: number;
    },
  ): { xpAwarded: number; unlocked: Array<{ id: string; title: string; description: string }> } {
    const user = this.data.users[userId];
    if (!user) return { xpAwarded: 0, unlocked: [] };

    const today = new Date().toISOString().slice(0, 10);
    if (!user.daily_challenge || user.daily_challenge.date !== today) {
      user.daily_challenge = this.defaultDailyChallenge(today);
    }

    let xpAwarded = Math.max(0, Math.round(params.xpDelta ?? 0));
    if (params.qualityMoveIncrement && params.qualityMoveIncrement > 0 && !user.daily_challenge.completed) {
      user.daily_challenge.progress = Math.min(
        user.daily_challenge.target,
        user.daily_challenge.progress + params.qualityMoveIncrement,
      );
      if (user.daily_challenge.progress >= user.daily_challenge.target) {
        user.daily_challenge.completed = true;
        xpAwarded += user.daily_challenge.reward_xp;
      }
    }

    if (params.outcome === 'win') {
      user.wins = (user.wins ?? 0) + 1;
      user.win_streak = (user.win_streak ?? 0) + 1;
      user.best_win_streak = Math.max(user.best_win_streak ?? 0, user.win_streak);
      if (!user.daily_challenge.completed) {
        user.daily_challenge.progress = user.daily_challenge.target;
        user.daily_challenge.completed = true;
        xpAwarded += user.daily_challenge.reward_xp;
      }
    } else if (params.outcome === 'loss') {
      user.losses = (user.losses ?? 0) + 1;
      user.win_streak = 0;
    } else if (params.outcome === 'draw') {
      user.draws = (user.draws ?? 0) + 1;
    }

    user.xp = (user.xp ?? 0) + xpAwarded;
    user.xp_level = Math.max(1, Math.floor(Math.sqrt(user.xp / 100)) + 1);

    if (!Array.isArray(user.achievements)) user.achievements = [];
    const unlocked: Array<{ id: string; title: string; description: string }> = [];
    const unlock = (id: string, title: string, description: string) => {
      if (user.achievements!.some((a) => a.id === id)) return;
      user.achievements!.push({ id, title, description, unlocked_at: new Date().toISOString() });
      unlocked.push({ id, title, description });
    };

    if ((user.wins ?? 0) >= 1) {
      unlock('first_win', 'Перша перемога', 'Виграйте вашу першу партію у ChessMind.');
    }
    if ((user.win_streak ?? 0) >= 3) {
      unlock('streak_3', 'Серія з 3 перемог', 'Переможіть у трьох партіях поспіль.');
    }
    if (params.puzzleSolved) {
      unlock('tactician_puzzle', 'Тактичний удар', 'Розвʼяжіть шахову задачу без підказки.');
    }
    if (
      params.outcome &&
      (params.blundersInGame ?? 1) === 0 &&
      (params.movesInGame ?? 0) >= 10
    ) {
      unlock('clean_game', 'Чиста партія', 'Завершіть партію (10+ ходів) без жодного грубого зівку.');
    }
    if (params.outcome === 'win' && params.level === 'expert') {
      unlock('expert_slayer', 'Майстер Експерту', 'Переможіть рівень Експерт.');
    }
    if (user.games_played >= 10) {
      unlock('veteran_10', 'Досвідчений гравець', 'Зіграйте 10 партій на платформі.');
    }

    this.saveToDisk();
    return { xpAwarded, unlocked };
  }

  public updateUserRole(userId: string, nextRole: UserRole): UserAccount | null {
    const user = this.data.users[userId];
    if (!user) return null;
    user.role = nextRole;
    user.is_admin = nextRole === 'admin';
    this.saveToDisk();
    return user;
  }

  public listUsers(): PublicUserDTO[] {
    return Object.values(this.data.users)
      .map((u) => this.toPublicUser(u))
      .sort((a, b) => (a.role === b.role ? b.last_login_at.localeCompare(a.last_login_at) : a.role === 'admin' ? -1 : 1));
  }

  // ---- Refresh Tokens ----
  public saveRefreshToken(record: RefreshTokenRecord) {
    this.data.refreshTokens[record.token_id] = record;
    // Prune expired tokens periodically
    const now = Date.now();
    for (const [id, rec] of Object.entries(this.data.refreshTokens)) {
      if (rec.expires_at < now - 86400_000) {
        delete this.data.refreshTokens[id];
      }
    }
    this.saveToDisk();
  }

  public findRefreshTokenByHash(tokenHash: string): RefreshTokenRecord | null {
    for (const rec of Object.values(this.data.refreshTokens)) {
      if (rec.token_hash === tokenHash) {
        return rec;
      }
    }
    return null;
  }

  public revokeRefreshToken(tokenId: string) {
    const rec = this.data.refreshTokens[tokenId];
    if (rec) {
      rec.revoked = true;
      this.saveToDisk();
    }
  }

  // ---- Audit Logs ----
  public addAuditLog(entry: Omit<AuditLogEntry, 'id' | 'timestamp'>): AuditLogEntry {
    const full: AuditLogEntry = {
      id: `aud-${crypto.randomUUID().slice(0, 12)}`,
      timestamp: new Date().toISOString(),
      ...entry,
    };
    this.data.auditLogs.unshift(full);
    if (this.data.auditLogs.length > 500) {
      this.data.auditLogs.length = 500;
    }
    this.saveToDisk();
    return full;
  }

  public listAuditLogs(limit = 100): AuditLogEntry[] {
    return this.data.auditLogs.slice(0, limit);
  }

  // ---- Game History ----
  public upsertHistoryGame(item: GameHistoryItem) {
    const idx = this.data.history.findIndex((h) => h.game_id === item.game_id);
    if (idx >= 0) {
      this.data.history[idx] = item;
    } else {
      this.data.history.unshift(item);
    }
    if (this.data.history.length > 200) {
      this.data.history.length = 200;
    }
    this.saveToDisk();
  }

  public listHistoryForUser(user: PublicUserDTO): GameHistoryItem[] {
    if (user.role === 'admin') {
      return this.data.history;
    }
    return this.data.history.filter((g) => g.owner_id === user.user_id);
  }

  public listAllHistory(): GameHistoryItem[] {
    return this.data.history;
  }

  public getHistoryGame(gameId: string): GameHistoryItem | null {
    return this.data.history.find((g) => g.game_id === gameId) ?? null;
  }
}

export const store = new ChessMindStore();
