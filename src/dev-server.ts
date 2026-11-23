/** 本地开发：用 node:http 承载同一个 handleRequest，配置来自 process.env。 */
import { createServer, type IncomingMessage } from "node:http";

import { handleRequest } from "./server.js";

const port = Number(process.env.PORT ?? 8787);

async function toRequest(req: IncomingMessage): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) value.forEach((v) => headers.append(key, v));
    else if (value !== undefined) headers.set(key, value);
  }
  const body = chunks.length > 0 && req.method !== "GET" && req.method !== "HEAD" ? Buffer.concat(chunks) : undefined;
  return new Request(`http://${req.headers.host ?? `localhost:${port}`}${req.url ?? "/"}`, {
    method: req.method,
    headers,
    ...(body ? { body } : {}),
  });
}

createServer(async (req, res) => {
  try {
    const response = await handleRequest(await toRequest(req), process.env);
    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error(error);
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "internal_error" }));
  }
}).listen(port, () => {
  console.log(`makers-mcp 本地服务：http://localhost:${port}/`);
});
