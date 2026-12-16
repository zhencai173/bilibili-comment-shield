# B站评论区净化助手 

## 受够了网络上无止境的争吵？来试试ai自动评论区屏蔽
基于 Google AI Studio **Gemini Decision 2 (`gemini-decision-2`)** 校准决策模型（并支持 OpenAI/Decisions 兼容自定义端点）的哔哩哔哩评论区争议内容实时屏蔽 Chrome 扩展。


## 安装与使用

1. 打开 Chrome 浏览器，访问 `chrome://extensions/`
2. 开启右上角 **开发者模式**
3. 点击 **加载已解压的扩展程序**，选择本目录：`bilibili-comment-shield-decision1`
4. 点击浏览器右上角扩展图标，在「规则与配置」中填入你的 [Google AI Studio API Key](https://aistudio.google.com/apikey)
5. 可先切到 **「Decision 1 实时测试」** 标签页用样例评论直接测试连通性与打分效果，再打开任意 B 站视频页体验。
