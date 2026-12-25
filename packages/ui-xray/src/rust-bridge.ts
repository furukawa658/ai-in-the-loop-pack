import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import readline from "node:readline";

interface PendingRequest {
  resolve: (value: string) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class RustUiaBridge {
  private readonly binaryPath: string;
  private process: ChildProcessWithoutNullStreams | undefined;
  private reader: readline.Interface | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();

  constructor(binaryPath: string) {
    this.binaryPath = binaryPath;
  }

  private async ensureStarted(): Promise<void> {
    if (this.process && this.process.exitCode === null) return;
    this.process = spawn(this.binaryPath, ["mcp"], { stdio: ["pipe", "pipe", "pipe"] });
    const child = this.process;
    child.on("error", (error) => this.rejectAll(error));
    child.on("exit", (code) => {
      this.process = undefined;
      this.reader?.close();
      this.reader = undefined;
      this.rejectAll(new Error(`UI-X-RAY native process exited (${code ?? "unknown"})`));
    });
    this.reader = readline.createInterface({ input: child.stdout });
    this.reader.on("line", (line) => {
      try {
        const message = JSON.parse(line) as {
          id?: number;
          error?: { message?: string };
          isError?: boolean;
          result?: { isError?: boolean; content?: Array<{ text?: string }> };
        };
        if (typeof message.id !== "number") return;
        const request = this.pending.get(message.id);
        if (!request) return;
        this.pending.delete(message.id);
        clearTimeout(request.timer);
        if (message.error || message.isError || message.result?.isError) {
          request.reject(new Error(message.error?.message ?? message.result?.content?.[0]?.text ?? "UI-X-RAY native error"));
        } else {
          request.resolve(message.result?.content?.[0]?.text ?? JSON.stringify(message.result));
        }
      } catch {
        // The native process writes MCP JSON lines only; ignore malformed local output.
      }
    });
    await this.request("initialize", {});
  }

  private request(method: string, params: Record<string, unknown>): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = this.process;
      if (!child) {
        reject(new Error("UI-X-RAY native process is not running"));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`UI-X-RAY native MCP request timed out: ${method}`));
      }, 10_000);
      this.pending.set(id, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  async callTool(name: "ui_scan" | "ui_act" | "ui_windows", argumentsValue: Record<string, unknown>): Promise<string> {
    await this.ensureStarted();
    return this.request("tools/call", { name, arguments: argumentsValue });
  }

  private rejectAll(error: Error): void {
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    this.pending.clear();
  }

  dispose(): void {
    this.rejectAll(new Error("UI-X-RAY native process disposed"));
    this.reader?.close();
    this.process?.kill();
    this.reader = undefined;
    this.process = undefined;
  }
}
