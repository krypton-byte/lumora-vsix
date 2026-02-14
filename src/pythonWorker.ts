import * as vscode from "vscode";
import * as cp from "child_process";
import * as path from "path";
import * as fs from "fs";
import * as readline from "readline";

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (reason: any) => void;
  id: string;
}

/**
 * Manages a persistent Python subprocess that communicates via JSON
 * over stdin/stdout. Supports request IDs, auto-restart on crash,
 * and a command queue.
 */
export class PythonWorker {
  private process: cp.ChildProcess | undefined;
  private rl: readline.Interface | undefined;
  private pending: Map<string, PendingRequest> = new Map();
  private requestCounter = 0;
  private context: vscode.ExtensionContext;
  private outputChannel: vscode.OutputChannel;
  private isStarting = false;
  private isShuttingDown = false;
  private startupResolve: ((value: void) => void) | undefined;
  private startupReject: ((reason: any) => void) | undefined;

  constructor(context: vscode.ExtensionContext) {
    this.context = context;
    this.outputChannel = vscode.window.createOutputChannel("Lumora Preview");
  }

  /**
   * Resolve the Python executable path.
   * Priority: config > workspace .venv > system python3
   */
  private resolvePythonPath(): string {
    const config = vscode.workspace.getConfiguration("lumora");
    const configPath = config.get<string>("pythonPath", "");
    if (configPath && fs.existsSync(configPath)) {
      return configPath;
    }

    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (workspaceFolders) {
      for (const folder of workspaceFolders) {
        for (const dir of [".venv", "venv"]) {
          const p = path.join(folder.uri.fsPath, dir, "bin", "python");
          if (fs.existsSync(p)) {
            return p;
          }
        }
      }
    }

    return "python3";
  }

  get isRunning(): boolean {
    return !!this.process && !this.isShuttingDown;
  }

  /**
   * Start the Python worker subprocess.
   */
  async start(): Promise<void> {
    if (this.isStarting) {
      return;
    }
    this.isStarting = true;
    this.isShuttingDown = false;

    const pythonPath = this.resolvePythonPath();
    const workerScript = path.join(
      this.context.extensionPath,
      "python",
      "worker.py"
    );

    this.outputChannel.appendLine(
      `Starting Python worker: ${pythonPath} ${workerScript}`
    );

    this.process = cp.spawn(pythonPath, [workerScript], {
      stdio: ["pipe", "pipe", "pipe"],
      cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd(),
    });

    this.process.stderr?.on("data", (data: Buffer) => {
      this.outputChannel.appendLine(`[stderr] ${data.toString().trimEnd()}`);
    });

    this.process.on("exit", (code) => {
      this.outputChannel.appendLine(`Worker exited with code ${code}`);
      this.cleanup();

      // Auto-restart if not intentionally shutting down
      if (!this.isShuttingDown) {
        this.outputChannel.appendLine("Auto-restarting worker...");
        setTimeout(() => {
          this.start().catch((e) => {
            this.outputChannel.appendLine(`Restart failed: ${e.message}`);
          });
        }, 1000);
      }
    });

    this.process.on("error", (err) => {
      this.outputChannel.appendLine(`Worker process error: ${err.message}`);
      this.cleanup();
    });

    this.rl = readline.createInterface({
      input: this.process.stdout!,
      terminal: false,
    });

    this.rl.on("line", (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) {
        return;
      }
      try {
        const data = JSON.parse(trimmed);

        // Startup ready signal (no id)
        if (data.status === "ready" && this.startupResolve) {
          this.startupResolve();
          this.startupResolve = undefined;
          this.startupReject = undefined;
          return;
        }

        // Match response to pending request by id
        const id = data.id;
        if (id !== undefined && this.pending.has(id)) {
          const req = this.pending.get(id)!;
          this.pending.delete(id);
          req.resolve(data);
        }
      } catch (e) {
        this.outputChannel.appendLine(`[parse error] ${trimmed}`);
      }
    });

    // Wait for ready signal
    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.isStarting = false;
        reject(new Error("Python worker timed out during startup"));
      }, 30000);

      this.startupResolve = () => {
        clearTimeout(timeout);
        this.isStarting = false;
        this.outputChannel.appendLine("Worker ready");
        resolve();
      };
      this.startupReject = (err: any) => {
        clearTimeout(timeout);
        this.isStarting = false;
        reject(err);
      };
    });
  }

  /**
   * Send a JSON command and wait for the response (matched by ID).
   */
  async sendCommand(command: any): Promise<any> {
    if (!this.process || !this.process.stdin) {
      // Try to restart
      await this.start();
      if (!this.process || !this.process.stdin) {
        throw new Error("Python worker is not running");
      }
    }

    const id = `req-${++this.requestCounter}`;
    command.id = id;

    return new Promise<any>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Request ${id} timed out`));
      }, 60000);

      this.pending.set(id, {
        id,
        resolve: (data: any) => {
          clearTimeout(timeout);
          resolve(data);
        },
        reject: (err: any) => {
          clearTimeout(timeout);
          reject(err);
        },
      });

      const json = JSON.stringify(command) + "\n";
      this.process!.stdin!.write(json, "utf-8");
    });
  }

  /**
   * Clean up on process exit — reject all pending requests.
   */
  private cleanup() {
    const wasStarting = this.isStarting;
    this.process = undefined;
    this.isStarting = false;

    if (this.rl) {
      this.rl.close();
      this.rl = undefined;
    }

    // Reject all pending
    for (const [, req] of this.pending) {
      req.reject(new Error("Worker process exited"));
    }
    this.pending.clear();

    if (wasStarting && this.startupReject) {
      this.startupReject(new Error("Worker process exited during startup"));
      this.startupResolve = undefined;
      this.startupReject = undefined;
    }
  }

  /**
   * Gracefully shut down the worker.
   */
  shutdown() {
    this.isShuttingDown = true;
    if (this.process && this.process.stdin) {
      try {
        this.process.stdin.write(
          JSON.stringify({ cmd: "shutdown" }) + "\n",
          "utf-8"
        );
      } catch {
        // ignore
      }
      setTimeout(() => {
        if (this.process) {
          this.process.kill();
          this.process = undefined;
        }
      }, 2000);
    }
    this.cleanup();
  }
}
