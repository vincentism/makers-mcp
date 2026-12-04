import type { Request as ExpressRequest, RequestHandler } from "express";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

import { ConfigurationError, type Env } from "./config.js";
import { handleRequest } from "./server.js";

type ContextRequest = ExpressRequest & { context?: { env?: Env; server?: { requestId?: string } } };

export const nodeRequestHandler: RequestHandler = async (req, res) => {
  try {
    const context = (req as ContextRequest).context;
    const env: Env = { ...process.env, ...context?.env };
    if (env.MAKERS_MCP_DEBUG_HEADERS === "1") {
      const start = Date.now();
      const identity = {
        diagnosticId: randomUUID(), method: req.method,
        path: new URL(req.originalUrl || req.url, "http://localhost").pathname.slice(0, 512),
        scfRequestId: String(context?.server?.requestId || req.headers["x-scf-request-id"] || req.headers["functions-request-id"] || "").slice(0, 128),
      };
      const report = (event: string) => console.info(JSON.stringify({
        event, ...identity, time: new Date().toISOString(), elapsedMs: Date.now() - start,
        ...(event === "request.received" ? {} : {
          status: res.statusCode, headersSent: res.headersSent, writableFinished: res.writableFinished,
          responseHeaders: Object.fromEntries([
            "functions-request-id", "eo-pages-inner-scf-status", "eo-pages-inner-status-intercept",
            "content-type", "content-length", "transfer-encoding", "cache-control",
          ].map(name => [name, res.getHeader(name) ?? null])),
        }),
      }));
      res.once("finish", () => report("response.finish"));
      res.once("close", () => { if (!res.writableFinished) report("response.close"); });
      report("request.received");
    }
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (Array.isArray(value)) value.forEach(item => headers.append(key, item));
      else if (value !== undefined) headers.set(key, value);
    }
    const method = req.method.toUpperCase();
    if (["TRACE", "TRACK", "CONNECT"].includes(method)) {
      res.status(405).set("Allow", "GET, HEAD, POST, OPTIONS").set("Cache-Control", "no-store").json({ error: "method_not_allowed" });
      return;
    }
    const init: RequestInit & { duplex?: "half" } = { method, headers };
    if (method !== "GET" && method !== "HEAD") {
      init.body = Readable.toWeb(req) as ReadableStream<Uint8Array>;
      init.duplex = "half";
    }
    const url = new URL(req.originalUrl || req.url, env.MAKERS_PUBLIC_URL ?? "http://localhost");
    const response = await handleRequest(new Request(url, init), env);
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    if (!response.body || method === "HEAD") {
      res.end();
    } else {
      await pipeline(Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>), res);
    }
  } catch (error) {
    if (error instanceof ConfigurationError) {
      console.error(`[makers-mcp] ${error.message}`);
      if (res.headersSent) res.destroy();
      else res.status(500).set("Cache-Control", "no-store").json({ error: "server_configuration_error", missing: error.missing });
    } else if (res.headersSent) res.destroy();
    else res.status(500).set("Cache-Control", "no-store").json({ error: "internal_error" });
  }
};
