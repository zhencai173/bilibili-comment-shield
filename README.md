# B站评论区净化助手 (`gemini-decision-2`)

基于 Google AI Studio **Gemini Decision 2 (`gemini-decision-2`)** 校准决策模型（并支持 OpenAI/Decisions 兼容自定义端点）的哔哩哔哩评论区争议内容实时屏蔽 Chrome 扩展（Manifest V3，无需构建步骤）。

## 为什么适合使用 `gemini-decision-2`

- **0 输出 Token & 并行一次前向传播**：通过 `POST https://generativelanguage.googleapis.com/v1beta/decisions`，可将多条评论（默认每批 10 条）打包到共享 `input` 中，并行评估每条评论的连续风险评分（`score`，0.00–3.00）与争议分类（`choice`），无 JSON 解析报错风险。
- **可调阈值实时生效**：模型返回校准概率与期望分值后，在弹窗中拖动阈值滑块（严格 `1.1` / 均衡 `1.5` / 宽松 `2.1`）可立即重新判定页面已扫描评论，无需重复调用 API。
- **适配新版 B站 Shadow DOM**：支持 `bili-comments` / `bili-comment-renderer` / `bili-comment-reply-renderer` / `bili-rich-text` 多层开放 Shadow DOM，并保留 `[doge]` 等表情文本上下文，同时兼容旧版 DOM。
- **安全过滤自动二分降级**：若批量请求中某条极端评论触发 API 输入安全过滤（HTTP 400），自动二分拆批重试，避免影响同批次其他正常评论。

## 安装与使用

1. 打开 Chrome 浏览器，访问 `chrome://extensions/`
2. 开启右上角 **开发者模式**
3. 点击 **加载已解压的扩展程序**，选择本目录：`bilibili-comment-shield-decision1`
4. 点击浏览器右上角扩展图标，在「规则与配置」中填入你的 [Google AI Studio API Key](https://aistudio.google.com/apikey)
5. 可先切到 **「Decision 1 实时测试」** 标签页用样例评论直接测试连通性与打分效果，再打开任意 B 站视频页体验。

## 运行单元测试

```bash
node --test tests/decisionClient.test.mjs
```
