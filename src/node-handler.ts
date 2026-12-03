import type { Request as ExpressRequest, RequestHandler } from "express";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

import { ConfigurationError, type Env } from "./config.js";
import { handleRequest } from "./server.js";

type ContextRequest = ExpressRequest & { context?: { env?: Env } };

export const nodeRequestHandler: RequestHandler = async (req, res) => {
  try {
    const env: Env = { ...process.env, ...(req as ContextRequest).context?.env };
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
