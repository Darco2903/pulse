import { execFile } from "child_process";
import type { Check } from "./types.js";

/**
 * Checks that a binary (ffmpeg, yt-dlp...) runs, once at startup. Its version (first line of
 * the output) is logged.
 * @param args ffmpeg needs ["-version"]
 */
export function binary(command: string, args = ["--version"], options: Omit<Check, "check" | "once"> = {}): Check {
    return {
        ...options,
        once: true,
        check: () =>
            new Promise<string>((resolve, reject) => {
                execFile(command, args, (err, stdout) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(stdout.split("\n")[0].trim());
                    }
                });
            }),
    };
}
