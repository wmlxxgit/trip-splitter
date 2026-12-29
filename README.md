# AI 出游管家（trip-splitter）

一个以**多人实时群聊**为核心的 AI 出游协同系统：管理员开启出游团并配置 AI 管家（支持 DeepSeek、通义千问、Kimi、智谱、豆包、OpenAI 等任意兼容模型），同行伙伴通过邀请链接填上名字即可免注册入群，全程由 AI 管家围绕同一个项目上下文协助查路线攻略、对话自动记账、汇总精确 AA 账单。

## 核心特性

### 1. 管理员管控 + 免注册邀请入群
- **仅管理员**可登录（基于 `.env` 的 `ADMIN_PASSWORD`），开启/删除出游团、移除成员并配置 AI 管家。
- **普通成员免注册**：点开管理员发送的邀请链接（`/?join=6位邀请码`），填上自己的名字（或认领已有名字）即可直接进入群聊。

### 2. 极简唤起 AI 出游管家
- 普通成员群聊**不触发** AI（不打扰、省 Token）。
- 需要 AI 时支持 3 种零门槛唤起方式：
  - 点击输入框左侧 **「✦ 问AI」** 一键开关（手机单手最顺手）
  - 消息中输入 **`@AI`** / **`@管家`**
  - 点击输入框上方 4 个快捷胶囊：**`📍 查路线攻略`**、**`💰 帮我记一笔`**、**`🧾 汇总结算`**、**`📋 整理行程板`**

### 3. 项目级连续任务与 AI 工具调用
AI 管家将整个出游团的全部聊天、行程攻略与账单视为一次完整连续任务（长对话超过阈值自动压缩历史摘要），并挂载后端工具真正干活：
- **行前规划（`update_itinerary` & 可选 `web_search`）**：查路线、美食、住宿并自动沉淀到右侧「行程攻略板」；管理员可按需配置博查搜索或 Tavily 开启实时联网搜索。
- **行中记账（`add_expense` / `delete_expense`）**：对话说“我付了民宿 1280 元 + 美团链接”，AI 自动识别付款人、分摊人与分享链接写入 MySQL，并在群里输出可撤回、可一键跳转美团/携程的记账卡片。
- **行后结算（`get_settlement_summary`）**：调用后端确定性的**整数「分」结算引擎**（不让大模型心算金额），输出每人实付/应摊/差额和最少转账次数方案，支持标记「已结清」与一键复制微信群账单。

### 4. 管理员可配置多模型 AI
- 支持一键切换 **DeepSeek**、**通义千问**、**Kimi**、**智谱 GLM**、**火山豆包**、**OpenAI** 或任意自定义 OpenAI 兼容接口。
- API Key 仅存后端 MySQL（前端脱敏展示），内置「测试连通性」按钮。

## 目录结构

```text
trip-splitter/
├── index.html      # 欢迎/受邀着陆页、三栏群聊工作台与管理员配置弹窗
├── style.css       # 响应式群聊样式（适配桌面端与手机浏览器）
├── app.js          # SSE 实时群聊、流式 Markdown、分享链接识别与卡片交互
├── server.js       # HTTP 服务、权限路由与 SSE 接口
├── ai.js           # AI 出游管家引擎（OpenAI 兼容流式 + Function Calling + 自动摘要）
├── db.js           # MySQL 连接池、7 张表自动建表迁移与 FOR UPDATE 行锁事务
├── auth.js         # 管理员口令校验与 HMAC Token 鉴权
├── sse.js          # Server-Sent Events 群聊实时广播中心
├── settlement.js   # 精确到分的 AA 均摊与最少转账次数计算引擎
├── schema.sql      # MySQL 完整建表脚本（参考）
└── .env.example    # 环境变量配置模板
```

## 快速部署与启动

### 1. 安装依赖

```bash
git clone https://github.com/wmlxxgit/trip-splitter.git
cd trip-splitter
npm install
```

### 2. 配置 `.env`

复制 `.env.example` 为 `.env` 并填写配置：

```env
PORT=3002
ADMIN_PASSWORD=设置你的强管理员口令

MYSQL_HOST=127.0.0.1
MYSQL_PORT=3306
MYSQL_USER=root
MYSQL_PASSWORD=你的数据库密码
MYSQL_DATABASE=trip_splitter
```

### 3. 启动服务

```bash
npm start
# 或使用 pm2 常驻守护：
pm2 start server.js --name trip-splitter && pm2 save
```

> 服务启动时会自动创建并平滑迁移 `trips`、`members`、`expenses`、`settled_transfers`、`messages`、`trip_context`、`ai_configs` 7 张 MySQL 表。

### 4. 首次使用流程

1. 打开网页点击 **「管理员登录」**，输入 `.env` 中配置的 `ADMIN_PASSWORD`。
2. 点击左下角 **「⚙ 配置 AI 管家」**，选择 DeepSeek（或其他模型）、填入 API Key，点「测试连通性」通过后保存。
3. 点击 **「+ 开启新出游团」**，复制右上角邀请链接发到微信群，伙伴填名字即可入群与 AI 管家一起规划和记账。
