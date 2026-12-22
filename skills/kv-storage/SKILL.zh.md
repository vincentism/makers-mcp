---
name: kv-storage
description: "EdgeOne Pages — kv storage guidance"
summary: "EdgeOne Pages kv storage"
metadata:
  priority: 6
  pathPatterns: []
  bashPatterns: []
  importPatterns: []
  promptSignals:
    phrases:
      - "kv"
      - "kv storage"
      - "EdgeKV"
      - "kv存储"
      - "kv 存储"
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
# KV 存储

EdgeOne Pages KV 是一项部署在多个边缘节点上的全球分布式**键值持久存储**服务。数据采用最终一致性模型，可在 **60 秒**内完成全球同步。

> ⚠️ KV 存储**仅在 Edge Functions 中可用** —— Node Functions 不支持。

## 前置条件（使用 KV 之前必须完成）

**在编写任何代码之前，必须先在 EdgeOne Pages 控制台中开通 KV 存储。**

### 第 1 步 —— 开通 KV 存储

1. 登录 [EdgeOne Pages 控制台](https://console.cloud.tencent.com/edgeone/pages)
2. 进入 **"KV Storage"** 页面
3. 点击 **"Apply Now"** 开通（免费额度包含 1 GB 存储）

### 第 2 步 —— 创建命名空间

命名空间是数据隔离的基本单位（类似一个独立的数据库）：

1. 在 "KV Storage" 页面点击 **"Create Namespace"**
2. 输入名称（例如 `my-kv-store`）
3. 等待创建完成

> 一个账号最多可创建 **10** 个命名空间。

### 第 3 步 —— 将命名空间绑定到项目

创建命名空间后，将其绑定到你的 EdgeOne Pages 项目并指定一个**变量名**。

**方式 A —— 从 KV Storage 页面：**
1. 打开命名空间 → **"Associated Projects"** 标签页
2. 点击 **"Bind Project"**
3. 选择项目并设置**变量名**（例如 `my_kv`）

**方式 B —— 从项目设置：**
1. 打开项目详情 → **"KV Storage"** 菜单
2. 点击 **"BindNamespace"**
3. 选择命名空间并设置**变量名**（例如 `my_kv`）

> **变量名**会成为 Edge Function 代码中的**全局变量**。不同的命名空间可以使用不同的变量名。

---

## 核心概念：KV 是一个全局变量

> ⚠️ **关键**：KV 命名空间以**全局变量**的方式访问 —— 它**不在** `context.env` 上。

```javascript
// ❌ WRONG — KV is NOT in context.env
export async function onRequest(context) {
  const KV = context.env.KV;
  await KV.get('key');
}

// ✅ CORRECT — my_kv is a global variable (name set when binding)
export async function onRequest(context) {
  const value = await my_kv.get('key');
}
```

---

## API 参考

所有方法都在全局 KV 变量（例如 `my_kv`）上调用。

### put —— 写入数据

```typescript
put(key: string, value: string | ArrayBuffer | ArrayBufferView | ReadableStream): Promise<void>
```

- `key`：键名（≤ 512 字节，仅限字母、数字和下划线）
- `value`：值（≤ 25 MB）
- 返回 `Promise<void>` —— 务必 `await` 以确认写入完成

```javascript
await my_kv.put('count', '100');
await my_kv.put('user', JSON.stringify({ name: 'Alice' }));
```

### get —— 读取数据

```typescript
get(key: string, type?: 'text' | 'json' | 'arrayBuffer' | 'stream'): Promise<string | object | ArrayBuffer | ReadableStream | null>
```

- `type` 默认为 `'text'`；使用 `'json'` 可自动反序列化
- 键不存在时返回 `null`

```javascript
const count = await my_kv.get('count');          // '100' (string)
const user  = await my_kv.get('user', 'json');   // { name: 'Alice' }
const buf   = await my_kv.get('file', 'arrayBuffer');
```

### delete —— 删除数据

```typescript
delete(key: string): Promise<void>
```

```javascript
await my_kv.delete('count');
```

### list —— 枚举键

```typescript
list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<ListResult>
```

**ListResult：**
```typescript
{
  complete: boolean;  // true if all keys have been returned
  cursor: string;     // pagination cursor for next page
  keys: Array<{ name: string }>;
}
```

**获取单页：**
```javascript
const result = await my_kv.list({ prefix: 'user:' });
// result.keys → [{ name: 'user:123' }, { name: 'user:456' }]
```

**分页遍历所有键：**
```javascript
let allKeys = [];
let result;
let cursor;
do {
  result = await my_kv.list({ prefix: 'user:', limit: 256, cursor });
  allKeys.push(...result.keys);
  cursor = result.cursor;
} while (!result.complete);
```

---

## 示例

### 页面浏览计数器

```javascript
// edge-functions/api/counter.js

export async function onRequest({ request }) {
  // my_kv is a global variable — NOT context.env.my_kv
  let count = await my_kv.get('page_views');
  count = count ? Number(count) + 1 : 1;

  await my_kv.put('page_views', String(count));

  return new Response(JSON.stringify({ views: count }), {
    headers: { 'Content-Type': 'application/json' },
  });
}
```

### 使用 KV 实现 CRUD

```javascript
// edge-functions/api/users/[id].js

export async function onRequestGet({ params }) {
  const user = await my_kv.get(`user:${params.id}`, 'json');
  if (!user) {
    return new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return new Response(JSON.stringify(user), {
    headers: { 'Content-Type': 'application/json' },
  });
}

export async function onRequestPost({ params, request }) {
  const data = await request.json();
  await my_kv.put(`user:${params.id}`, JSON.stringify(data));
  return new Response(JSON.stringify({ success: true }), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });
}

export async function onRequestDelete({ params }) {
  await my_kv.delete(`user:${params.id}`);
  return new Response(JSON.stringify({ success: true }), {
    headers: { 'Content-Type': 'application/json' },
  });
}
```

### 列出指定前缀的所有键

```javascript
// edge-functions/api/users.js

export async function onRequestGet() {
  const users = [];
  let result;
  let cursor;

  do {
    result = await my_kv.list({ prefix: 'user:', limit: 256, cursor });
    const fetched = await Promise.all(
      result.keys.map(k => my_kv.get(k.name, 'json'))
    );
    users.push(...fetched.filter(Boolean));
    cursor = result.cursor;
  } while (!result.complete);

  return new Response(JSON.stringify({ users }), {
    headers: { 'Content-Type': 'application/json' },
  });
}
```

---

## 常见错误

| 现象 | 原因 | 解决方法 |
|---------|-------|-----|
| `ReferenceError: my_kv is not defined` | 未开通 KV 或未绑定命名空间 | 在控制台开通 KV → 创建命名空间 → 绑定到项目 |
| 访问 `context.env.KV` 返回 `undefined` | KV 是**全局变量**，不在 `context.env` 上 | 直接使用 `my_kv.get(...)`（全局变量） |
| `get()` 返回的是 Promise 对象而非值 | 缺少 `await` | 务必对 KV 操作使用 `await` |
| KV 在生产环境可用，但在本地失败 | 项目未关联 | 运行 `edgeone pages link` |
| Node Functions 中 KV 不可用 | KV 仅在 Edge Functions 中可用 | 将 KV 逻辑迁移到 Edge Functions，或在 Node Functions 中使用外部数据库 |

---

## 限制

| 资源 | 限制 |
|----------|-------|
| 每个账号的存储空间（免费额度） | 1 GB |
| 键长度 | ≤ 512 字节 |
| 值大小 | ≤ 25 MB |
| 每个账号的命名空间数 | 10 |
| 一致性 | 最终一致（全球同步 ≤ 60 秒） |
| 每次调用返回的列表结果 | 最多 256 条 |
| 支持的运行时 | 仅 Edge Functions |

---

## 最佳实践

1. **使用键前缀**来组织数据：`user:123`、`cart:456`、`config:theme`
2. **处理 null** —— 键不存在时 `get()` 返回 `null`
3. `list()` 之后用 `Promise.all()` **批量读取**，而不是逐个 await
4. **写入操作务必用 try/catch 包裹**以进行错误处理
5. **序列化对象** —— `put()` 时使用 `JSON.stringify()`，`get()` 时使用 `'json'` 类型

---

## 本地开发

```bash
# 1. Link to a remote project (required for KV access)
edgeone pages link

# 2. Start dev server
edgeone pages dev

# 3. Test
curl http://localhost:8088/api/counter
```

## 生产部署

1. 在控制台开通 KV 存储
2. 创建命名空间
3. 将其绑定到项目（设置变量名）
4. 部署：
   ```bash
   edgeone pages deploy
   ```
