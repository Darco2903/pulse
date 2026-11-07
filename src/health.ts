import { execFileSync } from "child_process";
import type { IncomingMessage, ServerResponse } from "http";
import type { Check, HealthOptions, HealthReport, HealthStatus } from "./types.js";

const DEFAULT_TIMEOUT = 2000;

type CheckResult = { ok: true; detail?: string } | { ok: false; error: string };

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function runCheck(check: Check, timeout: number): Promise<CheckResult> {
    try {
        // Through then() so a check that throws synchronously is a failure too
        const value = await withTimeout(
            Promise.resolve().then(() => check.check()),
            check.timeout ?? timeout,
        );
        return { ok: true, detail: typeof value === "string" && value ? value : undefined };
    } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
}

/** For dev, where the build args aren't set */
function gitCommit(): string | null {
    try {
        const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
        }).trim();
        return commit || null;
    } catch {
        return null;
    }
}

/** The health report without the HTTP part, for servers that aren't Express or node:http */
export function createHealth(options: HealthOptions): { getHealth: () => Promise<HealthReport> } {
    const logger = options.logger ?? console;
    const timeout = options.timeout ?? DEFAULT_TIMEOUT;
    const checks = Object.entries(options.checks ?? {});
    // || and not ??: an unset Docker build arg gives an empty variable
    const commit = options.commit ?? (process.env.GIT_COMMIT || gitCommit());
    const buildTime = options.buildTime ?? (process.env.BUILD_TIME || null);

    // Only changes are logged, so a check failing on every healthcheck doesn't flood the logs
    const lastOk = new Map<string, boolean>();

    const run = async (name: string, check: Check): Promise<CheckResult> => {
        return runCheck(check, timeout).then((result) => {
            if (lastOk.get(name) !== result.ok) {
                lastOk.set(name, result.ok);
                if (result.ok) {
                    logger.info(`Health check ${name} OK${result.detail ? `: ${result.detail}` : ""}`);
                } else {
                    logger.warn(`Health check ${name} failed: ${result.error}`);
                }
            }
            return result;
        });
    };

    const onceResults = new Map(
        checks.filter(([, check]) => check.once).map(([name, check]) => [name, run(name, check)] as const),
    );

    const evaluate = async (): Promise<HealthReport> => {
        const results = await Promise.all(checks.map(([name, check]) => onceResults.get(name) ?? run(name, check)));
        const failed = checks.filter((_, i) => !results[i].ok);
        const status: HealthStatus = failed.some(([, check]) => check.critical)
            ? "down"
            : failed.length > 0
              ? "degraded"
              : "ok";

        return {
            status,
            version: options.version,
            // Left out when unknown, rather than null
            ...(commit && { commit }),
            ...(buildTime && { buildTime }),
            uptime: Math.floor(process.uptime()),
            ...(checks.length > 0 && {
                checks: Object.fromEntries(checks.map(([name], i) => [name, results[i].ok ? "ok" : "fail"])),
            }),
        };
    };

    let pending: Promise<HealthReport> | null = null;

    /** Requests that come in while the checks run share their result, a burst doesn't multiply them */
    const getHealth = () => {
        pending ??= evaluate().finally(() => {
            pending = null;
        });
        return pending;
    };

    return { getHealth };
}

/**
 * Middleware answering GET and HEAD on /health, works with Express and node:http. Register it
 * before the request logger and the catch-all routes.
 */
export function health(options: HealthOptions) {
    const path = options.path ?? "/health";
    const { getHealth } = createHealth(options);

    return (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => {
        const pathname = req.url?.split("?")[0];
        if (pathname !== path || (req.method !== "GET" && req.method !== "HEAD")) {
            next();
            return;
        }

        getHealth().then((report) => {
            const body = JSON.stringify(report);
            res.writeHead(report.status === "down" ? 503 : 200, {
                "Content-Type": "application/json; charset=utf-8",
                "Content-Length": Buffer.byteLength(body),
                "Cache-Control": "no-store",
            });
            res.end(req.method === "HEAD" ? undefined : body);
        }, next);
    };
}
