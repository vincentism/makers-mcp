/**
 * 根路径 `/` 的入口：`[[default]]` 只匹配一个及以上路径段，匹配不到 `/`，MCP 端点（POST /）由这里接管。
 */
export { onRequest } from "./[[default]].js";
