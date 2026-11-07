import http from "http";
import type { AddressInfo } from "net";
import { execFileSync } from "child_process";
import { health, createHealth, binary, type HealthOptions } from "../../src/index.js";

// Spied, to run outside of a git repository. execFile stays real for binary()
vi.mock("child_process", async (importOriginal) => {
    const actual = await importOriginal<typeof import("child_process")>();
    return { ...actual, execFileSync: vi.fn(actual.execFileSync) };
});

const logger = { info: vi.fn(), warn: vi.fn() };
const base = { version: "1.2.3", commit: "abc1234", buildTime: "2026-11-05T00:00:00Z", logger };

afterEach(() => {
    vi.clearAllMocks();
});

const fail = () => {
    throw new Error("boom");
};

describe("createHealth", () => {
    it("reports ok without checks", async () => {
        const report = await createHealth(base).getHealth();
        expect(report).toEqual({
            status: "ok",
            version: "1.2.3",
            commit: "abc1234",
            buildTime: "2026-11-05T00:00:00Z",
            uptime: expect.any(Number),
        });
        expect(report).not.toHaveProperty("checks");
    });

    it("is degraded when a non-critical check fails", async () => {
        const { getHealth } = createHealth({ ...base, checks: { db: { check: () => {} }, ytdlp: { check: fail } } });
        const report = await getHealth();
        expect(report.status).toBe("degraded");
        expect(report.checks).toEqual({ db: "ok", ytdlp: "fail" });
    });

    it("is down when a critical check fails", async () => {
        const { getHealth } = createHealth({ ...base, checks: { db: { check: fail, critical: true } } });
        expect((await getHealth()).status).toBe("down");
    });

    it("fails a check that rejects or times out", async () => {
        const { getHealth } = createHealth({
            ...base,
            timeout: 20,
            checks: {
                rejects: { check: () => Promise.reject(new Error("no")) },
                hangs: { check: () => new Promise(() => {}) },
            },
        });
        expect((await getHealth()).checks).toEqual({ rejects: "fail", hangs: "fail" });
        expect(logger.warn).toHaveBeenCalledWith("Health check hangs failed: timed out after 20ms");
    });

    it("never sends the failure reason or the check detail", async () => {
        const { getHealth } = createHealth({
            ...base,
            checks: { db: { check: () => Promise.reject(new Error("postgres://user:pass@db")) }, tool: { check: () => "v9" } },
        });
        const body = JSON.stringify(await getHealth());
        expect(body).not.toContain("postgres");
        expect(body).not.toContain("v9");
    });

    it("runs once checks a single time", async () => {
        const check = vi.fn(() => "v1");
        const { getHealth } = createHealth({ ...base, checks: { tool: { check, once: true } } });
        await getHealth();
        await getHealth();
        expect(check).toHaveBeenCalledTimes(1);
        expect(logger.info).toHaveBeenCalledWith("Health check tool OK: v1");
    });

    it("shares one run between concurrent requests", async () => {
        const check = vi.fn(() => new Promise((resolve) => setTimeout(resolve, 10)));
        const { getHealth } = createHealth({ ...base, checks: { db: { check } } });
        await Promise.all([getHealth(), getHealth(), getHealth()]);
        expect(check).toHaveBeenCalledTimes(1);
        await getHealth();
        expect(check).toHaveBeenCalledTimes(2);
    });

    it("only logs when a check changes state", async () => {
        let ok = false;
        const { getHealth } = createHealth({ ...base, checks: { db: { check: () => (ok ? undefined : fail()) } } });
        await getHealth();
        await getHealth();
        expect(logger.warn).toHaveBeenCalledTimes(1);
        ok = true;
        await getHealth();
        await getHealth();
        expect(logger.info).toHaveBeenCalledTimes(1);
    });

    it("takes the commit and build time from the environment", async () => {
        vi.stubEnv("GIT_COMMIT", "def5678");
        vi.stubEnv("BUILD_TIME", "2026-01-01T00:00:00Z");
        const report = await createHealth({ version: "1.0.0", logger }).getHealth();
        expect(report.commit).toBe("def5678");
        expect(report.buildTime).toBe("2026-01-01T00:00:00Z");
        vi.unstubAllEnvs();
    });

    it("leaves out the commit and build time when they are unknown", async () => {
        // Empty like an unset Docker build arg
        vi.stubEnv("GIT_COMMIT", "");
        vi.stubEnv("BUILD_TIME", "");
        vi.mocked(execFileSync).mockImplementationOnce(() => {
            throw new Error("not a git repository");
        });
        const report = await createHealth({ version: "1.0.0", logger }).getHealth();
        expect(report).toEqual({ status: "ok", version: "1.0.0", uptime: expect.any(Number) });
        vi.unstubAllEnvs();
    });

    it("falls back to git for the commit", async () => {
        vi.stubEnv("GIT_COMMIT", "");
        const report = await createHealth({ version: "1.0.0", logger }).getHealth();
        expect(report.commit).toMatch(/^[0-9a-f]{7,}$/);
        vi.unstubAllEnvs();
    });
});

describe("binary", () => {
    it("passes with the first line of the output", async () => {
        const { getHealth } = createHealth({ ...base, checks: { node: binary(process.execPath) } });
        expect((await getHealth()).checks).toEqual({ node: "ok" });
        expect(logger.info).toHaveBeenCalledWith(`Health check node OK: ${process.version}`);
    });

    it("fails when the binary is missing", async () => {
        const { getHealth } = createHealth({ ...base, checks: { missing: binary("no-such-binary-health-test") } });
        expect((await getHealth()).checks).toEqual({ missing: "fail" });
    });
});

describe("health middleware", () => {
    async function serve(options: HealthOptions) {
        const middleware = health(options);
        const server = http.createServer((req, res) =>
            middleware(req, res, () => {
                res.statusCode = 404;
                res.end();
            }),
        );
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        return { origin, close: () => new Promise((resolve) => server.close(resolve)) };
    }

    it("answers /health with the report", async () => {
        const { origin, close } = await serve(base);
        const res = await fetch(`${origin}/health?x=1`);
        expect(res.status).toBe(200);
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(res.headers.get("content-type")).toContain("application/json");
        expect((await res.json()).status).toBe("ok");
        await close();
    });

    it("answers 503 when down, without a body on HEAD", async () => {
        const { origin, close } = await serve({ ...base, checks: { db: { check: fail, critical: true } } });
        expect((await fetch(`${origin}/health`)).status).toBe(503);
        const head = await fetch(`${origin}/health`, { method: "HEAD" });
        expect(head.status).toBe(503);
        expect(await head.text()).toBe("");
        await close();
    });

    it("passes other paths and methods on", async () => {
        const { origin, close } = await serve({ ...base, path: "/status" });
        expect((await fetch(`${origin}/health`)).status).toBe(404);
        expect((await fetch(`${origin}/status`, { method: "POST" })).status).toBe(404);
        expect((await fetch(`${origin}/status`)).status).toBe(200);
        await close();
    });
});
