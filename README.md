# AA出游记（trip-splitter）

多人出行费用统计、邀请协同与一键均摊结算 Web 应用，基于原生 HTML/CSS/JS + Node.js + MySQL 构建。

## 核心功能

- **多行程独立管理**：每次出行单独建账本，支持新建、切换、重命名与删除行程，内置示例行程可一键体验。
- **多人邀请与协同记账**：
  - 每个行程自动生成 6 位唯一邀请码与专属邀请链接，支持一键复制链接或微信群邀请文案。
  - 好友点开链接（或输入邀请码）后，可**认领已有成员**或**输入昵称一键加入**，后续记账默认选中自己为付款人。
  - 后端使用 MySQL 事务 + 行级锁（`SELECT ... FOR UPDATE`），多人同时提交花费互不覆盖、无死锁，前端每 3 秒自动同步最新账单。
- **灵活的费用录入**：支持记录消费项目、金额、付款人、分类（餐饮/交通/住宿/门票/购物/其他）、日期与备注，支持**全员均摊**或**勾选部分参与成员分摊**，支持按付款人/分类筛选及编辑、删除。
- **精确结算与最优转账方案**：
  - 全程采用整数「分」计算并分配余数，消除浮点误差，确保总实付严格等于总应摊。
  - 自动输出每位成员的**实付金额 / 应摊金额 / 应收或应付差额**。
  - 采用贪心匹配算法生成**最少转账次数方案**，支持勾选「已结清」状态并实时同步。
  - 提供分类支出占比条形图及**一键复制微信群账单**文本。
- **数据备份与离线兼容**：支持 JSON 导入/导出备份；直接打开 `index.html` 也可在浏览器本地离线记账。

## 技术栈

- **前端**：原生 HTML5 / CSS3 / JavaScript（零框架、零构建依赖，自适应桌面端与移动端浏览器）
- **后端**：Node.js 原生 `http` 服务 + `mysql2` 连接池
- **数据库**：MySQL（InnoDB，`utf8mb4` 编码）

## 目录结构

```text
trip-splitter/
├── index.html        # 页面结构与弹窗
├── style.css         # 响应式样式
├── app.js            # 前端交互、实时同步与均摊结算算法
├── server.js         # HTTP 服务与 REST API 路由
├── db.js             # MySQL 连接池、自动建库建表与事务 CRUD
├── schema.sql        # MySQL 建表 SQL 脚本（参考）
├── .env.example      # 环境变量配置模板
├── package.json      # Node.js 依赖配置
└── .gitignore        # 忽略 .env 与 node_modules
```

## 快速开始

### 环境要求

- Node.js >= 18
- MySQL >= 5.7 或 8.0

### 1. 克隆项目并安装依赖

```bash
git clone https://github.com/wmlxxgit/trip-splitter.git
cd trip-splitter
npm install
```

### 2. 配置 MySQL 连接

复制 `.env.example` 为 `.env` 并填写你的数据库信息：

```env
PORT=3000
MYSQL_HOST=127.0.0.1
MYSQL_PORT=3306
MYSQL_USER=root
MYSQL_PASSWORD=your_password
MYSQL_DATABASE=trip_splitter
```

> 服务启动时会自动创建数据库（若账号具备建库权限）及 `trips`、`members`、`expenses`、`settled_transfers` 4 张表；如需手动初始化，可直接执行 `schema.sql`。

### 3. 启动服务

```bash
npm start
```

启动后即可通过以下地址访问：

- 本机浏览器：`http://localhost:3000`
- 同局域网手机/伙伴：`http://<本机局域网IP>:3000`（终端启动日志会自动打印）

## 主要 API 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/ping` | 服务与数据库连接状态检查 |
| `GET` | `/api/trips` | 获取行程列表 |
| `POST` | `/api/trips` | 创建新行程（自动生成 6 位邀请码） |
| `GET` | `/api/invite/:code` | 通过 6 位邀请码查询行程预览 |
| `POST` | `/api/trips/:id/join` | 认领已有成员或新昵称加入行程 |
| `PATCH` / `DELETE` | `/api/trips/:id` | 重命名或级联删除行程 |
| `POST` / `DELETE` | `/api/trips/:id/members[/:memberId]` | 添加或移除成员 |
| `POST` / `PUT` / `DELETE` | `/api/trips/:id/expenses[/:expId]` | 新增、编辑或删除单笔花费 |
| `POST` | `/api/trips/:id/settled` | 切换转账已结清状态 |

## 生产部署建议

- 推荐使用 `pm2` 或 `systemd` 守护 `node server.js` 进程，前置 Nginx 配置反向代理与 HTTPS 证书，即可直接将外网链接分享到微信群供多人异地协同记账。
- 请勿将 `.env` 提交到代码仓库。
