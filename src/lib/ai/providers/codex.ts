import "server-only";

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { AiError } from "../errors";
import { BaseProvider, withJsonSchema, type ChatAnswer, type ChatCall } from "../provider";
import { defaultCodexHome, readCodexModels } from "./codex-profiles";

/**
 * Runs headless `codex exec` using a signed-in local Codex CLI profile (`CODEX_HOME`).
 * Safe & clean: uses `--ephemeral` (no session files written), `-s read-only` (no filesystem
 * edits), `--skip-git-repo-check`, stdin prompt delivery (no Windows arg-length limits),
 * and `-o <tempFile>` to capture only the final assistant answer.
 */
export class CodexCliProvider extends BaseProvider {
  readonly kind = "CODEX" as const;
  private readonly codexHome: string;

  constructor(codexHome: string, model: string | null, timeoutMs: number) {
    super(model, timeoutMs);
    this.codexHome = codexHome.trim() || defaultCodexHome();
  }

  protected override acceptsTemperature(): boolean {
    return false;
  }

  protected override async fetchModels(): Promise<string[]> {
    return readCodexModels(this.codexHome);
  }

  protected override async chat(call: ChatCall): Promise<ChatAnswer> {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "dossier-codex-"));
    const outFile = path.join(tmpDir, "last-message.txt");

    try {
      const system = call.json ? withJsonSchema(call.system, call.json.schema) : call.system;
      const transcript = call.messages
        .map((m) => `${m.role === "user" ? "User" : "Assistant"}:\n${m.content}`)
        .join("\n\n");

      const prompt = [
        "You are answering a single direct completion request for a local app. Do not run shell commands or inspect files. Respond with ONLY the requested answer.",
        "",
        "System instructions:",
        system,
        "",
        transcript,
      ].join("\n");

      const args = [
        "exec",
        "--ephemeral",
        "--skip-git-repo-check",
        "-s",
        "read-only",
        "-m",
        call.model,
        "-o",
        outFile,
      ];

      if (call.effort) {
        args.push("-c", `model_reasoning_effort=${call.effort}`);
      }
      // Read prompt from stdin
      args.push("-");

      const { stdout, stderr, code } = await runCodexExec(args, prompt, this.codexHome, call.signal);

      let text = "";
      try {
        text = (await readFile(outFile, "utf8")).trim();
      } catch {
        text = stdout.trim();
      }

      if (code !== 0 && !text) {
        const detail = (stderr || stdout).trim().slice(0, 500);
        if (/not logged in|unauthorized|login|auth/i.test(detail)) {
          throw AiError.config(`Codex CLI (${this.codexHome}) is not signed in. Run \`codex login\` first.`);
        }
        if (/ENOENT|not recognized/i.test(detail)) {
          throw new AiError("unreachable", "Codex CLI (`codex`) was not found on PATH.", detail);
        }
        throw new AiError("provider", detail || `Codex CLI exited with code ${code}.`, detail);
      }

      if (!text) {
        throw new AiError("provider", "Codex CLI returned an empty response.", stderr.slice(0, 300));
      }

      return { text, cutOff: false };
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

function runCodexExec(
  args: string[],
  prompt: string,
  codexHome: string,
  signal: AbortSignal,
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const isWin = process.platform === "win32";
    const command = isWin ? process.env.ComSpec || "cmd.exe" : "codex";
    const spawnArgs = isWin ? ["/d", "/c", "codex.cmd", ...args] : args;

    const child = spawn(/*turbopackIgnore: true*/ command, spawnArgs, {
      cwd: os.tmpdir(),
      env: {
        ...process.env,
        CODEX_HOME: codexHome,
        NO_COLOR: "1",
      },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (err: Error | null, result?: { stdout: string; stderr: string; code: number | null }) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve(result!);
    };

    const onAbort = () => {
      try {
        child.kill();
      } catch {
        // ignore
      }
      finish(new DOMException("Aborted", "AbortError"));
    };

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        finish(new AiError("unreachable", "Codex CLI (`codex`) was not found on PATH.", error.message));
      } else {
        finish(error);
      }
    });
    child.on("close", (code) => {
      finish(null, { stdout, stderr, code });
    });

    child.stdin.on("error", () => {
      // Child may close stdin early on error
    });
    child.stdin.end(prompt, "utf8");
  });
}
