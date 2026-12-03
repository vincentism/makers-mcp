import { handleRequest } from "../src/server.js";
import type { EventContext } from "./[[default]].js";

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
