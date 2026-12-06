# AI 销售助手

为电商销售、客服和培训团队提供的工作台。团队可以在同一处回看销售会话、整理商品与售后资料、提炼经过审核的话术，并把这些知识用于新人学习、情境练习和考核。

![销售会话工作台。左侧是会话列表，中间是聊天记录，右侧是顾客原话索引](docs/screenshots/01-conversations.png)

*本文配图均为项目运行时的浏览器截图。对话、资料、账号和考核记录使用模拟演示数据。*

## 功能概览

| 模块 | 能做什么 |
| --- | --- |
| 销售会话 | 导入微信会话或通过 WeFlow 导入，在会话列表中检索客户和消息，跳回原始上下文。微信导入、自建语料与模拟数据分开查看。 |
| AI 问答与知识提炼 | 通过 RAG 检索会话和知识条目，辅助查找销售话术。将典型会话整理为顾客原话、推荐回复和要点，由人工核验。 |
| 客户与素材 | 管理客户资料和关联素材。素材库接收图片、PDF 和文本，后台提取内容，审核后可按知识检索、员工学习或考核等用途发布。 |
| 员工学习与情境练习 | 阅读已发布的 SOP 和业务规则，记录学习进度，按场景作答并回看薄弱项。主管可管理员工、题库及考核结果。 |
| AI 考核 | 按全部或指定场景设置题量、生成试卷、记录作答并查看评分。管理员可以维护出题场景。 |
| 数据中心 | 对会话清洗、标注和审核，自建训练样本，按 ShareGPT、Alpaca 或 OpenAI Chat 等格式导出。 |

## 页面实拍

### 知识提炼

把典型销售会话整理为推荐话术，运营人员可按分类和核验状态查看条目。

![知识提炼页展示顾客原话、推荐话术、核心要点和人工核验状态](docs/screenshots/05-knowledge-extraction.png)

### 素材导入与审核

提交原件后查看后台解析进度和提取结果。审核通过后，可将对应版本发布到已授权的用途。

![素材库导入与审核页展示待处理任务和文档识别结果](docs/screenshots/02-material-review.png)

### 员工学习

员工按场景查看已发布资料和版本，读完后记录学习进度。情境练习和易错题有独立入口。

![员工学习页展示价格异议、商品咨询、订单跟进和售后处理等资料](docs/screenshots/03-staff-learning.png)

### AI 考核

按场景预览题量分配，生成试卷后可查看试卷列表、作答记录和评分。

![AI 考核页展示全场景分题结果、试卷列表和作答入口](docs/screenshots/04-ai-assessment.png)

## 系统架构

```mermaid
flowchart LR
    UI["React 销售工作台"] --> API["FastAPI 销售服务"]
    API --> DB[("PostgreSQL + pgvector")]
    API --> LLM["语言模型与向量模型"]
    API -->|"工作台账号桥接"| HUB["素材与员工培训中台"]
    HUB --> HDB[("独立 PostgreSQL + pgvector")]
    WORKER["后台解析与评分 Worker"] --> HDB
    HUB --> FILES["TOS 或本地演示存储"]
    WORKER --> FILES
```

前端使用 **React、TypeScript、Vite、Tailwind CSS**，后端使用 **FastAPI、SQLAlchemy、Pydantic**。销售工作台和中台可独立部署。中台保存素材的修订、审核和发布记录，通过 Worker 处理文件解析、向量索引和评分任务。

## 快速开始

需要 Git、Docker Compose 和 Python 3.11 或更新版本。以下命令在项目根目录运行。

```bash
git clone https://github.com/onlyxxx-zc/ai-sale-course.git
cd ai-sale-course
cp backend/env.example backend/.env
python -c "import secrets; print(secrets.token_hex(24))"
```

把生成的值填入根目录本地 `.env` 的 `POSTGRES_PASSWORD`。已有数据库请填写它当前使用的密码。首次使用可在 `backend/.env` 按需填模型配置。需要跨重启保留登录状态时，在此文件中配置独立生成的 `JWT_SECRET_KEY`。

```bash
docker compose up -d --build
docker compose ps
```

- 打开 [销售工作台](http://localhost/) 创建本地账号并登录。
- 打开 [API 文档](http://localhost:8000/docs) 查看接口，用 [就绪检查](http://localhost:8000/ready) 确认服务能连接数据库。
- 在 IDE 里分别启动前后端时，参照 [Windows 使用教程](使用教程.md)。
- 启用素材解析、发布和员工培训时，另行启动中台 API 和 Worker，并配置账号桥接。命令和配置见 [电商中台运行与验收](docs/电商中台运行与验收.md)。

新数据库从空库启动。会话、已发布资料和考核记录在导入或创建后显示。问答、知识提炼和生成式评分需要可用的模型配置。

## 代码导航

| 路径 | 内容 |
| --- | --- |
| [frontend/](frontend/) | 销售工作台、素材库和员工培训页面 |
| [backend/app/routers/](backend/app/routers/) | 销售工作台 API 和中台网关 |
| [backend/app/services/](backend/app/services/) | 会话导入、清洗、知识检索和考核逻辑 |
| [backend/app/hub/](backend/app/hub/) | 中台的素材解析、审核发布、培训和后台任务 |
| [backend/tests/](backend/tests/) · [frontend/tests/](frontend/tests/) | 后端和前端测试 |
| [DEPLOY.md](DEPLOY.md) | Docker 部署说明 |
