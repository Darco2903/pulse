#!/usr/bin/env node
/**
 * For Docker HEALTHCHECK: exits 0 when /health answers 200 (ok or degraded), 1 otherwise.
 * The URL is the first argument, then $HEALTHCHECK_URL, then https://127.0.0.1:$SERVER_PORT/health
 */
import http from "http";
import https from "https";

const url = new URL(
    process.argv[2] ?? process.env.HEALTHCHECK_URL ?? `https://127.0.0.1:${process.env.SERVER_PORT ?? 8080}/health`,
);

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];

const options: https.RequestOptions = {
    // The certificate is for the public domain, not for 127.0.0.1: there is nothing to verify on loopback
    rejectUnauthorized: !LOOPBACK.includes(url.hostname),
    timeout: 4000,
};

function onResponse(res: http.IncomingMessage) {
    res.resume();
    if (res.statusCode !== 200) {
        console.error(`${url} answered ${res.statusCode}`);
    }
    process.exit(res.statusCode === 200 ? 0 : 1);
}

const req = url.protocol === "http:" ? http.get(url, options, onResponse) : https.get(url, options, onResponse);
req.on("timeout", () => req.destroy(new Error(`${url} timed out`)));
req.on("error", (err) => {
    console.error(err.message);
    process.exit(1);
});
