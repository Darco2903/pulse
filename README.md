# @darco2903/pulse

`/health` endpoint and Docker healthcheck for Node.js web servers. No dependencies, works with Express and `node:http`.

## Installation

```sh
npm install @darco2903/pulse
```

## Usage

```ts
import { health, binary } from "@darco2903/pulse";

// Before the request logger and the catch-all routes
app.use(
  health({
    version: pkg.version,
    logger, // pino, console...
    checks: {
      db: { check: () => db.query("SELECT 1"), critical: true },
      ffmpeg: binary("ffmpeg", ["-version"]),
    },
  }),
);
```

`GET /health`:

```json
{
  "status": "ok",
  "version": "2.3.0",
  "commit": "05cb060",
  "buildTime": "2026-11-05T10:00:00Z",
  "uptime": 3600,
  "checks": { "db": "ok", "ffmpeg": "ok" }
}
```

| Status     | When                       | HTTP |
| ---------- | -------------------------- | ---- |
| `ok`       | every check passes         | 200  |
| `degraded` | a non-critical check fails | 200  |
| `down`     | a critical check fails     | 503  |

The endpoint is public, so it only says whether each check passed. Why a check failed, and what a check returned (like the version of a binary), is logged instead, and only when a check changes state, so a failing check doesn't flood the logs.

### Options

| Option      | Default                                          |
| ----------- | ------------------------------------------------ |
| `version`   | required                                         |
| `commit`    | `$GIT_COMMIT`, then `git rev-parse --short HEAD` |
| `buildTime` | `$BUILD_TIME`                                    |

`commit` and `buildTime` are left out of the report when they are unknown, so a Docker image built without the build args below only has the version and uptime.
| `path`      | `/health`                                        |
| `checks`    | none                                             |
| `timeout`   | `2000` ms per check                              |
| `logger`    | `console`                                        |

### Checks

A check fails when it throws, rejects or times out.

| Field      | Description                                          |
| ---------- | ---------------------------------------------------- |
| `check`    | the function to run                                  |
| `critical` | if it fails, the app is `down` instead of `degraded` |
| `once`     | run once at startup and keep the result              |
| `timeout`  | overrides the `timeout` option                       |

`binary(command, args = ["--version"])` is a `once` check that runs a binary and logs the first line of its output.

Concurrent requests share one run of the checks. For a server that isn't Express or `node:http`, `createHealth(options).getHealth()` gives the report without the HTTP part.

## Docker

```dockerfile
ARG GIT_COMMIT
ARG BUILD_TIME
ENV GIT_COMMIT=$GIT_COMMIT BUILD_TIME=$BUILD_TIME

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
    CMD ["node", "node_modules/@darco2903/pulse/dist/healthcheck.js"]
```

With the build args passed in `compose.yml`:

```yaml
build:
  context: .
  args:
    GIT_COMMIT: ${GIT_COMMIT:-}
    BUILD_TIME: ${BUILD_TIME:-}
```

```bash
GIT_COMMIT=$(git rev-parse --short HEAD) BUILD_TIME=$(date -u +%Y-%m-%dT%H:%M:%SZ) docker compose up -d --build
```

`healthcheck.js` exits 0 when the endpoint answers 200 (`ok` or `degraded`). It calls the URL given as first argument, then `$HEALTHCHECK_URL`, then `https://127.0.0.1:$SERVER_PORT/health`. The certificate isn't verified on loopback, since it is for the public domain.
