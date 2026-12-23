---
name: python-functions
description: "EdgeOne Makers — Python cloud functions guidance"
summary: "EdgeOne Makers Python cloud functions"
metadata:
  priority: 6
  pathPatterns: []
  bashPatterns: []
  importPatterns: []
  promptSignals:
    phrases:
      - "python function"
      - "python函数"
      - "python的函数"
      - "flask"
      - "fastapi"
      - "django"
      - "sanic"
      - "python api"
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
# Python Functions

`cloud-functions/` 下的 Python 3.10 运行时函数。支持 Handler 类、WSGI（Flask/Django）和 ASGI（FastAPI/Sanic）三种模式，并自动检测依赖。

> **运行时：** Python 3.10 — 自动检测框架、自动安装依赖，无需手动配置。

## 开发模式

| 模式 | 适用场景 | 路由 | 框架 |
|------|----------|---------|-----------|
| **Handler** | 简单 API，Serverless 风格 | 文件系统路由（文件 = 路由） | 无（标准 `BaseHTTPRequestHandler`） |
| **WSGI 框架** | 完整 Web 应用，RESTful API | 框架内置路由 | Flask、Django |
| **ASGI 框架** | 完整 Web 应用，RESTful API | 框架内置路由 | FastAPI、Sanic |

## Handler 模式

文件：`cloud-functions/api/hello.py`

```python
from http.server import BaseHTTPRequestHandler

class handler(BaseHTTPRequestHandler):

    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write('{"message": "Hello from Python Functions!"}'.encode('utf-8'))
```

访问方式：`GET /api/hello`

**Handler 模式的关键规则：**
- 类必须命名为 `handler`（小写），并继承 `BaseHTTPRequestHandler`
- 通过实现 `do_GET`、`do_POST`、`do_PUT`、`do_DELETE` 等方法来处理不同的 HTTP 方法

### 处理 POST 请求

```python
# cloud-functions/api/users/index.py
from http.server import BaseHTTPRequestHandler
import json

class handler(BaseHTTPRequestHandler):

    def do_POST(self):
        content_length = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(content_length).decode('utf-8')
        data = json.loads(body) if body else {}

        self.send_response(201)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        response = json.dumps({'message': 'Created', 'data': data})
        self.wfile.write(response.encode('utf-8'))
```

### Handler 类的属性

| 属性/方法 | 类型 | 说明 |
|-----------------|------|-------------|
| `self.path` | `str` | 请求路径（含查询参数） |
| `self.command` | `str` | HTTP 方法（GET、POST 等） |
| `self.headers` | `dict-like` | 请求头 |
| `self.rfile` | `file` | 请求体输入流 |
| `self.wfile` | `file` | 响应体输出流 |
| `self.send_response(code)` | 方法 | 发送 HTTP 状态码 |
| `self.send_header(key, value)` | 方法 | 发送响应头 |
| `self.end_headers()` | 方法 | 结束响应头 |

### 获取查询参数

```python
# cloud-functions/api/search.py
from http.server import BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

class handler(BaseHTTPRequestHandler):

    def do_GET(self):
        parsed = urlparse(self.path)
        query_params = parse_qs(parsed.query)
        name = query_params.get('name', ['Guest'])[0]

        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(f'{{"hello": "{name}"}}'.encode('utf-8'))
```

## Flask 框架（WSGI）

文件：`cloud-functions/api/index.py`

```python
from flask import Flask, jsonify, request

app = Flask(__name__)

@app.route('/users', methods=['GET'])
def get_users():
    return jsonify({
        'users': [
            {'id': 1, 'name': 'Alice'},
            {'id': 2, 'name': 'Bob'}
        ]
    })

@app.route('/users', methods=['POST'])
def create_user():
    data = request.get_json()
    return jsonify({'message': 'User created', 'user': data}), 201
```

访问方式：`GET /api/users`、`POST /api/users`

> **路由前缀剥离**：运行时会自动剥离文件系统路由前缀。`api/index.py` → 前缀为 `/api`，因此请求 `/api/users` 在 Flask 内部变为 `/users`。框架路由只能定义为相对路径。

## FastAPI 框架（ASGI）

文件：`cloud-functions/api/index.py`

```python
from fastapi import FastAPI

app = FastAPI()

@app.get('/items')
async def list_items():
    return {'items': [{'id': 1, 'name': 'Item A'}, {'id': 2, 'name': 'Item B'}]}

@app.get('/items/{item_id}')
async def get_item(item_id: int):
    return {'item_id': item_id, 'name': f'Item {item_id}'}

@app.post('/items')
async def create_item(item: dict):
    return {'message': 'Item created', 'item': item}
```

访问方式：`GET /api/items`、`GET /api/items/123`、`POST /api/items`

## 文件系统路由

```
cloud-functions/
├── api/
│   ├── index.py
│   ├── hello.py
│   ├── users/
│   │   ├── index.py
│   │   ├── list.py
│   │   └── [id].py
│   ├── orders/
│   │   └── index.py
│   └── [[default]].py
```

| 文件路径 | 路由 |
|-----------|-------|
| `cloud-functions/api/index.py` | `example.com/api` |
| `cloud-functions/api/hello.py` | `example.com/api/hello` |
| `cloud-functions/api/users/index.py` | `example.com/api/users` |
| `cloud-functions/api/users/[id].py` | `example.com/api/users/:id` |
| `cloud-functions/api/[[default]].py` | `example.com/api/*`（兜底） |

### 路由匹配优先级（从高到低）

1. **静态路由** —— 精确匹配（例如 `/api/users/list`）
2. **单级动态路由** —— `[param]` 匹配一个路径段（例如 `/api/users/[id]`）
3. **兜底动态路由** —— `[[param]]` 匹配一个或多个路径段（例如 `/api/[[default]]`）

### 入口文件识别

只有符合以下模式的 `.py` 文件才会被注册为路由：
- `class handler(BaseHTTPRequestHandler)` —— Handler 类模式
- `app = Flask(...)` / `app = FastAPI(...)` —— 框架实例模式
- `application = get_wsgi_application()` —— Django WSGI 模式

其他 `.py` 文件会被视为辅助模块 —— 会复制到构建产物中供导入，但不会注册为路由。

## 动态路由参数

```python
# cloud-functions/api/users/[id].py
from http.server import BaseHTTPRequestHandler

class handler(BaseHTTPRequestHandler):

    def do_GET(self):
        user_id = self.path.strip('/')
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(f'{{"user_id": "{user_id}"}}'.encode('utf-8'))
```

## 依赖管理

### 自动检测

构建器会扫描 `cloud-functions/` 下所有 `.py` 文件中的 `import` 语句，并自动检测第三方包。支持的包包括：`fastapi`、`flask`、`django`、`sanic`、`requests`、`httpx`、`pydantic`、`sqlalchemy`、`redis`、`pymongo`、`numpy`、`pandas` 等。

### 手动声明依赖

请将 `requirements.txt` 放在以下位置之一（按优先级排序）：
1. `cloud-functions/requirements.txt`（推荐）
2. 项目根目录的 `requirements.txt`

```txt
# cloud-functions/requirements.txt
flask>=2.0.0
redis>=4.0.0
openai>=1.0.0
```

与自动检测的依赖合并时，用户声明的版本具有最高优先级。

### 排除的目录

以下目录不会被扫描，也不会复制到构建产物中：
- `__pycache__`、`.git`、`node_modules`
- `venv`、`.venv`（虚拟环境）
- `scripts`（本地测试脚本）
- `tests`、`.pytest_cache`（测试文件）

## 本地开发

本 MCP 不使用 EdgeOne CLI，云函数在这里没有本地开发服务器。请在预览部署上验证改动：

1. 调用 `deploy` 工具，传入 `target: "preview"`，并在 `source` 中传入项目文件（`type: "inline"`）。
2. 打开返回的预览 `url`，调用函数路径，例如 `GET /api/data`。
3. 如果部署失败，请通过 `get_deployment_log` 读取返回的构建日志地址。

## 限制

| 资源 | 限制 |
|----------|-------|
| 代码包大小 | 128 MB（含依赖） |
| 请求体 | 6 MB |
| 实际运行时间 | 120 秒 |
| 运行时 | Python 3.10 |

⚠️ 不要在本地存储持久化文件 —— 持久数据请使用外部存储（例如 Tencent Cloud COS）。

## 模板项目

- **Handler 模式**：[python-handler-template](https://github.com/TencentEdgeOne/python-handler-template) | [预览](https://python-handler-template.edgeone.site)
- **FastAPI**：[python-fastapi-template](https://github.com/TencentEdgeOne/python-fastapi-template) | [预览](https://python-fastapi-template.edgeone.site)
- **Flask**：[python-flask-template](https://github.com/TencentEdgeOne/python-flask-template) | [预览](https://python-flask-template.edgeone.site)
- **Django**：[python-django-template](https://github.com/TencentEdgeOne/python-django-template) | [预览](https://python-django-template.edgeone.site)
