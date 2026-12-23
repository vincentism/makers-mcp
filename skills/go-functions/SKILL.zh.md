---
name: go-functions
description: "EdgeOne Makers — Go cloud functions guidance"
summary: "EdgeOne Makers Go cloud functions"
metadata:
  priority: 6
  pathPatterns: []
  bashPatterns: []
  importPatterns: []
  promptSignals:
    phrases:
      - "go function"
      - "go函数"
      - "go的函数"
      - "gin"
      - "echo"
      - "chi"
      - "fiber"
      - "go api"
      - "golang"
    allOf: []
    anyOf:
      - "edgeone"
      - "pages"
    noneOf:
      - "cloudflare"
      - "vercel"
      - "aws lambda"
      - "netlify"
    minScore: 6
  validate: []
---
# Go Functions

`cloud-functions/` 下的 Go 运行时函数。编译型语言，高性能、内存占用低、冷启动快。支持 Handler 模式（文件系统路由）和 Framework 模式（Gin、Echo、Fiber、Chi）。

> **运行时：**Go 1.26+——由平台自动交叉编译。无需手动配置构建。

## 开发模式

| 模式 | 适用场景 | 路由 | 框架 |
|------|----------|---------|-----------|
| **Handler** | 简单 API、Serverless 风格 | 文件系统路由（文件 = 路由） | 无（标准 `net/http`） |
| **Framework** | 完整 Web 应用、RESTful API | 框架内置路由 | Gin / Echo / Fiber / Chi |

⚠️ 每个项目只能使用**一种模式**——不要混用 Handler 和 Framework 模式。

## Handler 模式

每个 `.go` 文件导出一个与 `http.HandlerFunc` 签名匹配的 handler 函数。

文件：`cloud-functions/hello.go`

```go
package handler

import (
    "encoding/json"
    "net/http"
)

func Handler(w http.ResponseWriter, r *http.Request) {
    w.Header().Set("Content-Type", "application/json")
    json.NewEncoder(w).Encode(map[string]string{
        "message": "Hello from Go Functions on EdgeOne Makers!",
    })
}
```

访问方式：`GET /hello`

**Handler 模式的关键规则：**
- 包名必须是 `handler`
- 导出函数必须匹配 `http.HandlerFunc` 签名：`func(http.ResponseWriter, *http.Request)`
- 函数名可以是任意合法的导出 Go 名称（例如 `Handler`、`ServeHTTP`、`GetUsers`）

## Framework 模式（Gin 示例）

**零配置、开箱即用**：编写标准的框架代码——平台会在构建时自动处理端口适配和路径映射。

文件：`cloud-functions/api.go`

```go
package main

import (
    "net/http"
    "github.com/gin-gonic/gin"
)

func main() {
    r := gin.Default()

    v1 := r.Group("/v1")
    {
        v1.GET("/hello", func(c *gin.Context) {
            c.JSON(http.StatusOK, gin.H{
                "message": "Hello from Gin on EdgeOne Makers!",
            })
        })

        users := v1.Group("/users")
        {
            users.GET("", listUsersHandler)
            users.GET("/:id", getUserHandler)
            users.POST("", createUserHandler)
        }
    }

    r.Run(":9000")
}
```

访问方式：`GET /api/v1/hello`、`GET /api/v1/users` 等。

### 入口文件名决定 URL 前缀

| 入口文件 | URL 前缀 | 前端访问路径 | 框架路由 |
|-----------|-----------|--------------|----------------|
| `index.go` | `/`（无前缀） | `/v1/hello` | `/v1/hello` |
| `main.go` | `/main` | `/main/v1/hello` | `/v1/hello` |
| `api.go` | `/api` | `/api/v1/hello` | `/v1/hello` |

> 当入口文件不是 `index.go` 时，前端必须加上文件名前缀。但框架路由保持不变——前缀在到达框架之前会被剥离。

## Framework 模式 — Echo 示例

文件：`cloud-functions/api.go`

```go
package main

import (
    "net/http"
    "github.com/labstack/echo/v4"
)

func main() {
    e := echo.New()

    e.GET("/hello", func(c echo.Context) error {
        return c.JSON(http.StatusOK, map[string]string{
            "message": "Hello from Echo!",
        })
    })

    e.Logger.Fatal(e.Start(":9000"))
}
```

## 文件系统路由（Handler 模式）

```
cloud-functions/
├── index.go
├── hello-makers.go
├── helloworld.go
├── api/
│   ├── users/
│   │   ├── list.go
│   │   ├── geo.go
│   │   └── [id].go
│   ├── visit/
│   │   └── index.go
│   └── [[default]].go
```

| 文件路径 | 路由 |
|-----------|-------|
| `cloud-functions/index.go` | `example.com/` |
| `cloud-functions/hello-makers.go` | `example.com/hello-makers` |
| `cloud-functions/api/users/list.go` | `example.com/api/users/list` |
| `cloud-functions/api/users/[id].go` | `example.com/api/users/:id` |
| `cloud-functions/api/[[default]].go` | `example.com/api/*`（兜底） |

## 动态路由

| 文件路径 | 示例 URL | 是否匹配？ |
|-----------|-------------|--------|
| `api/users/[id].go` | `/api/users/1024` | ✅ 是 |
| `api/users/[id].go` | `/api/users/vip/1024` | ❌ 否 |
| `api/[[default]].go` | `/api/books/list` | ✅ 是 |
| `api/[[default]].go` | `/api/1024` | ✅ 是 |

## 支持的框架

- **Gin** — [go-gin-template](https://github.com/TencentEdgeOne/go-gin-template)
- **Echo** — [go-echo-template](https://github.com/TencentEdgeOne/go-echo-template)
- **Chi** — [go-chi-template](https://github.com/TencentEdgeOne/go-chi-template)
- **Fiber** — 支持，模式类似
- **标准 `net/http`** — Handler 模式，无需框架

## 本地开发

此 MCP 不使用 EdgeOne CLI，云函数在这里也没有本地开发服务器。请在预览部署上验证改动：

1. 调用 `deploy` 工具，传入 `target: "preview"` 以及 `source` 中的项目文件（`type: "inline"`）。
2. 打开返回的预览 `url` 并调用函数路径，例如 `GET /api/data`。
   本地无需安装 Go：平台会自动构建 `go.mod` 项目。只有在运行单元测试时才需要本地的 Go 工具链。
3. 如果部署失败，请通过 `get_deployment_log` 读取返回的构建日志地址。

## 限制

| 资源 | 限制 |
|----------|-------|
| 代码包大小 | 128 MB |
| 请求体 | 6 MB |
| 实际运行时间 | 120 秒 |
| 运行时 | Go 1.26+（向下兼容） |

⚠️ 不要在本地存储持久化文件——持久数据请使用外部存储（例如腾讯云 COS）。

## 模板项目

- **Handler 模式**：[go-handler-template](https://github.com/TencentEdgeOne/go-handler-template) | [预览](https://go-handler-template.edgeone.site)
- **Gin 框架**：[go-gin-template](https://github.com/TencentEdgeOne/go-gin-template) | [预览](https://go-gin-template.edgeone.site)
- **Echo 框架**：[go-echo-template](https://github.com/TencentEdgeOne/go-echo-template) | [预览](https://go-echo-template.edgeone.site)
- **Chi 框架**：[go-chi-template](https://github.com/TencentEdgeOne/go-chi-template) | [预览](https://go-chi-template.edgeone.site)
