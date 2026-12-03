import express from "express";

import type { Env } from "../src/config.js";
import { nodeRequestHandler } from "../src/node-handler.js";
import { handleRequest } from "../src/server.js";

const app = express();
app.disable("x-powered-by");
app.use(nodeRequestHandler);
Object.assign(app, {
  fetch: (request: Request, env: Env = process.env): Promise<Response> => handleRequest(request, env),
});

export default app;
