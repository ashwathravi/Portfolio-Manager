/**
 * Whether the scheduled jobs run on time (launch item i71). Every job has a
 * schedule; a job is "ok" when it has succeeded since its most recent run
 * fell due, "failed" when that run failed (or was cut off), and "late" when
 * nothing has run since. A job added to a schedule production already ran is
 * "pending" until its first run falls due: the slots before it was added are
 * ones it couldn't have run in (x35). /api/health/jobs reports this publicly
 * in coarse terms, never error text, so the production monitor
 * (.github/workflows/production-monitor.yml) or any uptime service can alert
 * when a job fails or stops running.
 *
 * The nightly jobs and the daily SEC job record their runs in job_runs (src/lib/jobs/runner.ts);
 * the nightly backup records one row per run from its workflow
 * (scripts/db/record-backup-run.ts).
 *
 * A run can succeed without doing its work. A price run stores no day when
 * it is rate-limited, out of its time budget or the day's file isn't out yet;
 * a snapshots run values nothing while held positions haven't been checked
 * against splits through the newest close. So the report also says whether
 * the newest stored close, and the newest close the snapshots were brought up
 * to, are recent enough ({@link assessFreshness}), and counts as degraded when
 * either isn't, whatever the jobs say.
 */

import { and, eq, inArray, sql } from "drizzle-orm";

import { db } from "@/db";
import { jobRuns, type JobRunStatus } from "@/db/schema";
import { lastCompletedSession, previousTradingDay } from "@/lib/markets/market-hours";
import { buildLatestBarDateQuery } from "@/lib/markets/price-store";
import type { SnapshotJobDetail } from "@/lib/portfolio/valuation-snapshots";

import type { DatabaseReadiness } from "./readiness";

type Database = typeof db;

export interface JobSchedule {
    /** job_runs.job */
    job: string;
    /**
     * When it runs, in UTC: "minute hour * * weekdays". Only the hour is
     * used. Vercel Hobby runs a cron job at any minute of its hour, and
     * GitHub starts scheduled workflows late under load.
     */
    cron: string;
    /** How long after its hour begins a run must have succeeded. */
    graceMinutes: number;
    /**
     * For a job added to a schedule production already ran: the UTC date
     * (YYYY-MM-DD) the deploy that added it went out, or the next day when it
     * went out once that day's scheduled hour had begun. Slots before then
     * don't count, since it couldn't have run in them, and neither do runs.
     * Left out for a job that has been in every run.
     */
    addedOn?: string;
}

/** vercel.json's schedule for /api/cron/daily (a test keeps them equal). */
export const DAILY_JOBS_CRON = "30 22 * * 1-5";
/** .github/workflows/database-backup.yml's schedule (a test keeps them equal). */
export const BACKUP_CRON = "41 6 * * *";
/** The job name the backup workflow records its runs under. */
export const BACKUP_JOB = "backup";
/** The names in src/lib/jobs/daily-jobs.ts, in order (a test keeps them equal). */
export const DAILY_JOB_NAMES = ["expired-sessions", "ask-history", "plaid", "prices", "snapshots", "alerts", "email"] as const;
/**
 * The nightly jobs added after production started running the nightly
 * route, with the date each was deployed ({@link JobSchedule.addedOn}). A job
 * added from now on needs its date here, or it reads late from a run from
 * before it existed: a test lists the jobs that have none.
 */
export const DAILY_JOBS_ADDED_ON: Readonly<Partial<Record<(typeof DAILY_JOB_NAMES)[number], string>>> = {
    // Merged on Saturday 14 November 2026 (#185, #187), after Friday's run.
    alerts: "2026-11-14",
    email: "2026-11-14",
};
/**
 * vercel.json's schedule for /api/cron/alpha-radar (a test keeps them equal):
 * every day, after SEC has published the previous business day's filings.
 */
export const ALPHA_RADAR_CRON = "15 11 * * *";
/** The job /api/cron/alpha-radar runs (src/lib/alpha-radar/daily-refresh.ts). */
export const ALPHA_RADAR_JOB_NAME = "alpha-radar";

/**
 * How long after 06:00 UTC the backup must have succeeded: until midnight
 * UTC. GitHub starts scheduled workflows late under load, lately by most of a
 * day, so a tighter deadline reported a backup that ran later that day.
 */
export const BACKUP_GRACE_MINUTES = 18 * 60;

/** How long after its hour begins a nightly run must have succeeded. */
const DAILY_GRACE_MINUTES = 120;

export const JOB_SCHEDULES: readonly JobSchedule[] = [
    // The run takes at most five minutes (the route's maxDuration).
    ...DAILY_JOB_NAMES.map((job): JobSchedule => {
        const addedOn = DAILY_JOBS_ADDED_ON[job];
        return { job, cron: DAILY_JOBS_CRON, graceMinutes: DAILY_GRACE_MINUTES, ...(addedOn ? { addedOn } : {}) };
    }),
    { job: ALPHA_RADAR_JOB_NAME, cron: ALPHA_RADAR_CRON, graceMinutes: 120 },
    // About ten minutes, after a start GitHub may delay: scheduled runs have
    // started 8 to 13 hours late since late November, so the run has until
    // midnight UTC (BACKUP_GRACE_MINUTES).
    { job: BACKUP_JOB, cron: BACKUP_CRON, graceMinutes: BACKUP_GRACE_MINUTES },
];

/** A "running" row older than this was cut off (the route stops at five minutes). */
export const STUCK_AFTER_MS = 15 * 60_000;

/**
 * "pending": added since its most recent run fell due, with nothing run
 * since; its first run isn't due yet. Like "ok", it isn't a problem.
 */
export type JobHealthStatus = "ok" | "pending" | "late" | "failed";

export interface JobHealth {
    job: string;
    status: JobHealthStatus;
    /** When its last successful run started, or null if none has. */
    lastSucceededAt: string | null;
    /**
     * Since when a successful run counts: the start of the hour its most
     * recent due run belongs to, or, for a job added since then, the start of
     * the day it was added ({@link JobSchedule.addedOn}).
     */
    dueSince: string;
}

/** Whether data the nightly jobs keep is as recent as their schedule says it should be. */
export interface FreshnessHealth {
    /** "stale" when `latest` is older than `oldestAllowed`, or null. */
    status: "ok" | "stale";
    /** The newest Eastern trading date the data is through, or null when there is none. */
    latest: string | null;
    /** The oldest `latest` may be: one session before the one the last due nightly run was for. */
    oldestAllowed: string;
}

export interface JobHealthReport {
    status: "ok" | "degraded";
    database: DatabaseReadiness;
    jobs: JobHealth[];
    /** The newest stored close. Null when the database couldn't be read. */
    closes: FreshnessHealth | null;
    /** The newest close a snapshots run valued the portfolios at. Null when the database couldn't be read. */
    snapshots: FreshnessHealth | null;
    checkedAt: string;
}

/** What one check reads from the database. */
export interface JobHealthData {
    /** Each job's runs; a job that never ran has none. */
    runs: readonly JobRunSummary[];
    /** The newest date in price_bars, or null when nothing is stored. */
    latestClose: string | null;
    /** The newest close a successful snapshots run was brought up to ({@link buildSnapshotsThroughQuery}), or null. */
    snapshotsThrough: string | null;
}

/** One job's runs, summarised by {@link buildJobHealthQuery}. */
export interface JobRunSummary {
    job: string;
    lastSucceededAt: Date | null;
    latestStartedAt: Date | null;
    latestStatus: JobRunStatus | null;
}

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/** The hour and weekdays (0 = Sunday) of a "minute hour * * weekdays" cron line. */
export function parseDailyCron(cron: string): { hour: number; days: ReadonlySet<number> } {
    const fields = cron.trim().split(/\s+/);
    const [minute, hour, dayOfMonth, month, weekdays] = fields;
    if (
        fields.length !== 5
        || !/^\d{1,2}$/.test(minute) || Number(minute) > 59
        || !/^\d{1,2}$/.test(hour) || Number(hour) > 23
        || dayOfMonth !== "*" || month !== "*"
    ) {
        throw new Error(`Unsupported schedule "${cron}": expected "minute hour * * weekdays".`);
    }

    const days = new Set<number>();
    for (const part of weekdays === "*" ? ["0-6"] : weekdays.split(",")) {
        const range = /^([0-6])(?:-([0-6]))?$/.exec(part);
        if (!range) throw new Error(`Unsupported weekdays "${weekdays}" in "${cron}".`);
        const from = Number(range[1]);
        const to = range[2] === undefined ? from : Number(range[2]);
        if (to < from) throw new Error(`Unsupported weekdays "${weekdays}" in "${cron}".`);
        for (let day = from; day <= to; day += 1) days.add(day);
    }
    return { hour: Number(hour), days };
}

/** The start of the scheduled hour of the most recent run whose grace has passed. */
export function lastDueSlot(schedule: JobSchedule, now: Date): Date {
    const { hour, days } = parseDailyCron(schedule.cron);
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour);
    // Every weekday set has a slot within the last week; one more day covers
    // today's slot not being due yet.
    for (let back = 0; back <= 7; back += 1) {
        const slot = new Date(today - back * DAY_MS);
        if (days.has(slot.getUTCDay()) && slot.getTime() + schedule.graceMinutes * 60_000 <= now.getTime()) {
            return slot;
        }
    }
    throw new Error(`No run of "${schedule.cron}" falls due in a week.`);
}

/** The start of the UTC day a job was added on, or null for a job that has been in every run. */
export function addedAt(schedule: JobSchedule): Date | null {
    if (schedule.addedOn === undefined) return null;
    const day = /^\d{4}-\d{2}-\d{2}$/.test(schedule.addedOn) ? new Date(`${schedule.addedOn}T00:00:00.000Z`) : null;
    if (!day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== schedule.addedOn) {
        throw new Error(`Unsupported addedOn "${schedule.addedOn}" for "${schedule.job}": expected a date, YYYY-MM-DD.`);
    }
    return day;
}

export function assessJob(schedule: JobSchedule, summary: JobRunSummary | undefined, now: Date): JobHealth {
    const lastDue = lastDueSlot(schedule, now);
    const added = addedAt(schedule);
    // Added since its last run fell due: it couldn't have run in that one, so
    // it waits for its first, and only what ran since it was added counts.
    const pending = added !== null && added > lastDue;
    const due = pending ? added : lastDue;
    const lastSucceededAt = summary?.lastSucceededAt ?? null;
    const latestStartedAt = summary?.latestStartedAt ?? null;

    let status: JobHealthStatus = pending ? "pending" : "late";
    if (lastSucceededAt && lastSucceededAt >= due) {
        status = "ok";
    } else if (latestStartedAt && latestStartedAt >= due) {
        const cutOff = summary?.latestStatus === "running"
            && now.getTime() - latestStartedAt.getTime() > STUCK_AFTER_MS;
        if (summary?.latestStatus === "failed" || cutOff) status = "failed";
    }

    return {
        job: schedule.job,
        status,
        lastSucceededAt: lastSucceededAt?.toISOString() ?? null,
        dueSince: due.toISOString(),
    };
}

/** The nightly jobs' schedule, which the stored closes and the snapshots follow. */
const NIGHTLY_SCHEDULE: JobSchedule = { job: "prices", cron: DAILY_JOBS_CRON, graceMinutes: DAILY_GRACE_MINUTES };

/**
 * Whether data the nightly run brings up to the latest session (the stored
 * closes, then the snapshots valued at them) is recent enough, given the
 * newest session it is through. The last due run should have reached the
 * session that had closed when its hour began (every close, early ones
 * included, is before 22:00 UTC). One session behind is allowed: the day's
 * file may not be out yet when the run starts, and the price catch-up then
 * stops ("not-published") and stores it, and the snapshots value it, the
 * next night. Anything older means two due runs got no further, whatever
 * they reported, and so does having nothing at all.
 */
export function assessFreshness(latest: string | null, now: Date): FreshnessHealth {
    const session = lastCompletedSession(lastDueSlot(NIGHTLY_SCHEDULE, now));
    const oldestAllowed = previousTradingDay(session);
    return { status: latest !== null && latest >= oldestAllowed ? "ok" : "stale", latest, oldestAllowed };
}

/** Each scheduled job's last success and latest run, in one small query. */
export function buildJobHealthQuery(jobs: readonly string[], database: Pick<Database, "select"> = db) {
    return database
        .select({
            job: jobRuns.job,
            lastSucceededAt: sql<Date | null>`max(${jobRuns.startedAt}) filter (where ${jobRuns.status} = 'succeeded')`
                .mapWith(jobRuns.startedAt),
            latestStartedAt: sql<Date | null>`max(${jobRuns.startedAt})`.mapWith(jobRuns.startedAt),
            latestStatus: sql<JobRunStatus | null>`(array_agg(${jobRuns.status} order by ${jobRuns.startedAt} desc))[1]`,
        })
        .from(jobRuns)
        .where(inArray(jobRuns.job, [...jobs]))
        .groupBy(jobRuns.job);
}

/** The snapshots job's name in job_runs. */
const SNAPSHOTS_JOB = "snapshots" satisfies (typeof DAILY_JOB_NAMES)[number];
/** Where a snapshots run that valued every portfolio it could records the close it valued them at. */
const SNAPSHOTS_THROUGH = "latest" satisfies keyof Extract<SnapshotJobDetail, { latest: string }>;

/**
 * The newest close a successful snapshots run was brought up to: `latest` in
 * its detail. A run that skipped (no closes, or held positions not yet
 * checked against splits through the newest close) records `skipped`
 * instead, so it doesn't count. Portfolios that changed after the close, or
 * that wait for a re-import after a split, don't hold it back: those are the
 * user's to change, and the run still records how far it got.
 */
export function buildSnapshotsThroughQuery(database: Pick<Database, "select"> = db) {
    const through = sql`${jobRuns.detail} ->> ${SNAPSHOTS_THROUGH}`;
    return database
        .select({ date: sql<string | null>`max(${through})` })
        .from(jobRuns)
        .where(and(
            eq(jobRuns.job, SNAPSHOTS_JOB),
            eq(jobRuns.status, "succeeded"),
            sql`${through} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`,
        ));
}

/**
 * What a check reads: the jobs' runs, the newest stored close
 * (price_bars_date_idx serves it) and how far the snapshots got (the
 * snapshots job's rows of job_runs_job_started_at_idx).
 */
export async function loadJobHealthData(
    jobs: readonly string[],
    database: Pick<Database, "select"> = db,
): Promise<JobHealthData> {
    const runs = await buildJobHealthQuery(jobs, database);
    const [close] = await buildLatestBarDateQuery(database);
    const [snapshots] = await buildSnapshotsThroughQuery(database);
    return { runs, latestClose: close?.date ?? null, snapshotsThrough: snapshots?.date ?? null };
}

export interface JobHealthCheckOptions {
    /** Whether a database connection is configured at all. */
    isConfigured: () => boolean;
    /** What the check reads for these jobs ({@link loadJobHealthData}). */
    load: (jobs: readonly string[]) => Promise<JobHealthData>;
    schedules?: readonly JobSchedule[];
    /** How long a load may take before the database counts as unavailable. */
    timeoutMs?: number;
    /** How long a report is reused, so a public endpoint can't hammer the database. */
    cacheMs?: number;
    /** How long a report without the database is reused, so it recovers quickly. */
    unavailableCacheMs?: number;
    now?: () => number;
}

/**
 * The check behind /api/health/jobs. Reports are cached and concurrent
 * callers share one load. A failed load reports the database as unavailable,
 * never the error, and so does every check while a load that outlived its
 * timeout is still outstanding: it may hold a pooled connection, and a
 * public endpoint mustn't fill the pool during an outage.
 */
export function createJobHealthCheck({
    isConfigured,
    load,
    schedules = JOB_SCHEDULES,
    timeoutMs = 5_000,
    cacheMs = 60_000,
    unavailableCacheMs = 10_000,
    now = Date.now,
}: JobHealthCheckOptions): () => Promise<JobHealthReport> {
    let cached: { report: JobHealthReport; expiresAt: number } | null = null;
    let inFlight: Promise<JobHealthReport> | null = null;
    let outstandingLoad: Promise<unknown> | null = null;

    async function loadOnce(): Promise<JobHealthData | null> {
        if (outstandingLoad) return null;
        const attempt = load(schedules.map((schedule) => schedule.job));
        outstandingLoad = attempt;
        attempt.then(settle, settle);
        function settle() {
            if (outstandingLoad === attempt) outstandingLoad = null;
        }
        return withTimeout(attempt, timeoutMs);
    }

    async function check(): Promise<JobHealthReport> {
        const checkedAt = new Date(now());
        const degraded = (database: DatabaseReadiness): JobHealthReport => ({
            status: "degraded",
            database,
            jobs: [],
            closes: null,
            snapshots: null,
            checkedAt: checkedAt.toISOString(),
        });
        if (!isConfigured()) return degraded("not_configured");

        const data = await loadOnce();
        if (!data) return degraded("unavailable");

        const byJob = new Map(data.runs.map((summary) => [summary.job, summary]));
        const jobs = schedules.map((schedule) => assessJob(schedule, byJob.get(schedule.job), checkedAt));
        const closes = assessFreshness(data.latestClose, checkedAt);
        const snapshots = assessFreshness(data.snapshotsThrough, checkedAt);
        const fresh = closes.status === "ok" && snapshots.status === "ok";
        // A job waiting for its first run isn't a problem.
        const onSchedule = jobs.every((job) => job.status === "ok" || job.status === "pending");
        return {
            status: onSchedule && fresh ? "ok" : "degraded",
            database: "ok",
            jobs,
            closes,
            snapshots,
            checkedAt: checkedAt.toISOString(),
        };
    }

    return async () => {
        if (cached && now() < cached.expiresAt) return cached.report;
        if (inFlight) return inFlight;

        inFlight = check()
            .then((report) => {
                const ttl = report.database === "unavailable" ? unavailableCacheMs : cacheMs;
                cached = { report, expiresAt: now() + ttl };
                return report;
            })
            .finally(() => {
                inFlight = null;
            });
        return inFlight;
    };
}

/** The load's result, or null when it fails or takes longer than `timeoutMs`. */
async function withTimeout<T>(attempt: Promise<T>, timeoutMs: number): Promise<T | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
    });
    try {
        return await Promise.race([attempt.catch(() => null), timeout]);
    } finally {
        clearTimeout(timer);
    }
}
