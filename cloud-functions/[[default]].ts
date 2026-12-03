import { handleRequest } from "../src/server.js";

export interface EventContext {
  request: Request;
  env: Record<string, string | undefined>;
}

export function onRequestGet(context: EventContext): Promise<Response> {
  return handleRequest(context.request, context.env);
}

export function onRequestHead(context: EventContext): Promise<Response> {
  return handleRequest(context.request, context.env);
}

export function onRequestPost(context: EventContext): Promise<Response> {
  return handleRequest(context.request, context.env);
}

export function onRequestOptions(context: EventContext): Promise<Response> {
  return handleRequest(context.request, context.env);
}
