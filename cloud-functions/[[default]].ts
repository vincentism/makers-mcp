/**
 * EdgeOne Makers Cloud Functions 入口：根目录 catch-all，接管 /.well-known/* 等子路径（根路径 / 见 index.ts）。
 * 平台按 Web 标准调用 onRequest(context)；环境变量从 context.env 读（Makers 控制台或 `edgeone makers env set` 配置）。
 */
import { handleRequest } from "../src/server.js";

interface EventContext {
  request: Request;
  env: Record<string, string | undefined>;
}

export function onRequest(context: EventContext): Promise<Response> {
  return handleRequest(context.request, context.env);
}
