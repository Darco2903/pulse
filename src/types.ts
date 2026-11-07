export interface Check {
    /** Throws or rejects when the check fails. A returned string (a version...) is logged, never sent */
    check: () => unknown;
    /** A failing critical check makes the app "down" (503), any other one only "degraded" (200) */
    critical?: boolean;
    /** Run once at startup and keep the result, for things that don't change while the app runs */
    once?: boolean;
    /** In milliseconds, defaults to the timeout of the options */
    timeout?: number;
}

/** pino, console... */
export interface Logger {
    info(message: string): void;
    warn(message: string): void;
}

export interface HealthOptions {
    version: string;
    /** Defaults to $GIT_COMMIT, then to `git rev-parse --short HEAD` */
    commit?: string;
    /** Defaults to $BUILD_TIME */
    buildTime?: string;
    /** Defaults to /health */
    path?: string;
    checks?: Record<string, Check>;
    /** Timeout of each check in milliseconds, defaults to 2000 */
    timeout?: number;
    /** Defaults to console */
    logger?: Logger;
}

export type HealthStatus = "ok" | "degraded" | "down";

/** Public: check results are only ok/fail, the reason of a failure is logged */
export interface HealthReport {
    status: HealthStatus;
    version: string;
    /** Left out when unknown (no option, no $GIT_COMMIT and not in a git repository) */
    commit?: string;
    /** Left out when unknown (no option and no $BUILD_TIME) */
    buildTime?: string;
    /** In seconds */
    uptime: number;
    checks?: Record<string, "ok" | "fail">;
}
