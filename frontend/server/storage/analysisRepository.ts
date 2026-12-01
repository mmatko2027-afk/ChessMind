import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from '../config/settings.ts';
import type { StoredAnalysisJob } from '../types.ts';

interface PersistedAnalysisData {
  jobsById: Record<string, StoredAnalysisJob>;
  jobIdByGame: Record<string, string>;
}

const DEFAULT_ANALYSIS_PATH = path.join(ROOT_DIR, 'data', 'chessmind_analysis.json');

class AnalysisRepository {
  private filePath: string = DEFAULT_ANALYSIS_PATH;
  private data: PersistedAnalysisData = {
    jobsById: {},
    jobIdByGame: {},
  };

  constructor(customPath?: string) {
    if (customPath) this.filePath = customPath;
    this.load();
  }

  public configurePathForTest(customPath: string) {
    this.filePath = customPath;
    this.data = { jobsById: {}, jobIdByGame: {} };
    this.load();
  }

  private load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<PersistedAnalysisData>;
        this.data = {
          jobsById: raw.jobsById && typeof raw.jobsById === 'object' ? raw.jobsById : {},
          jobIdByGame: raw.jobIdByGame && typeof raw.jobIdByGame === 'object' ? raw.jobIdByGame : {},
        };
      }
    } catch {
      this.data = { jobsById: {}, jobIdByGame: {} };
    }
  }

  private save() {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf-8');
    } catch {
      // Ignore write issues on read-only paths
    }
  }

  public upsertJob(job: StoredAnalysisJob) {
    this.data.jobsById[job.job_id] = job;
    this.data.jobIdByGame[job.game_id] = job.job_id;
    this.save();
  }

  public getJobById(jobId: string): StoredAnalysisJob | null {
    return this.data.jobsById[jobId] ?? null;
  }

  public getJobByGameId(gameId: string): StoredAnalysisJob | null {
    const jobId = this.data.jobIdByGame[gameId];
    if (!jobId) return null;
    return this.data.jobsById[jobId] ?? null;
  }

  public listJobsForOwner(ownerId: string | null): StoredAnalysisJob[] {
    const all = Object.values(this.data.jobsById);
    if (!ownerId) return all;
    return all.filter((j) => j.owner_id === ownerId);
  }
}

export const analysisRepository = new AnalysisRepository();
