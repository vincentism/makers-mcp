import { createServer } from "node:http";

import app from "../cloud-functions/[[default]].js";

const port = Number(process.env.PORT ?? 8787);

createServer(app).listen(port, "127.0.0.1", () => {
  console.log(`makers-mcp 本地服务：http://localhost:${port}/`);
});
