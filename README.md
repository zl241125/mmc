# LangChain.js Node.js 应用

这是一个使用 LangChain.js 构建的简单 Node.js 应用，演示了如何与 OpenAI 的 GPT 模型进行交互。

## 功能特性

- 使用 LangChain.js 框架
- 集成 OpenAI GPT-3.5-turbo 模型
- 支持自定义提示模板
- 环境变量配置
- 错误处理

## 安装步骤

1. 安装依赖：
```bash
npm install
```

2. 配置环境变量：
```bash
cp .env.example .env
```

3. 在 `.env` 文件中添加你的 OpenAI API 密钥：
```
OPENAI_API_KEY=your_actual_api_key_here
```

## 运行应用

```bash
# 普通运行
npm start

# 开发模式（自动重启）
npm run dev
```

## 项目结构

```
├── index.js          # 主应用文件
├── package.json      # 项目配置
├── .env.example      # 环境变量示例
├── .env              # 环境变量（需要自己创建）
├── .gitignore        # Git 忽略文件
└── README.md         # 项目说明
```

## 扩展功能

你可以基于这个基础应用添加更多功能：

- 不同类型的链（Sequential Chain, Router Chain 等）
- 向量数据库集成
- 文档加载和处理
- 记忆功能
- 流式响应
- Web 接口

## 获取 OpenAI API 密钥

1. 访问 [OpenAI Platform](https://platform.openai.com/)
2. 注册或登录账户
3. 前往 API Keys 页面
4. 创建新的 API 密钥
5. 将密钥添加到 `.env` 文件中