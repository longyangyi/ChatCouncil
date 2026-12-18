# ChatCouncil · AI评审团

ChatCouncil 让多个**网页端AI**回答同一个问题，指挥它们互相评价、各自整合，最终输出最优秀模型的整合稿。支持 ChatGPT、Gemini、元宝、智谱清言和 DeepSeek 五个平台。

## 安装步骤

1. 到右侧 [Release](https://github.com/longyangyi/ChatCouncil/releases) 页面，下载对应浏览器的插件
2. Chrome 地址栏打开 `chrome://extensions`，Edge 地址栏打开 `edge://extensions`，开启右上角或左下角「开发者模式」。点「加载已解压的扩展程序」，选中解压后的文件夹，或者直接把插件拖进浏览器
3. Firefox：地址栏打开 `about:debugging#/runtime/this-firefox`，点「临时载入附加组件」，选中解压目录里的 `manifest.json` 即可

更详细的安装、升级、登录准备和故障处理见 [使用说明](使用说明.md)。

## 使用教程

1. **初答**：统一提问所有模型，并排查看各个初步回答
2. **互评与结果**：每个模型收到匿名编号的初答，输出排名、简评和各自的整合稿，最终评审区汇总分数，选择最优答案

互评时原问题和各模型的回答会被分享给其他参与平台，匿名编号只隐藏模型标签，正文可能仍包含身份信息。完整的流程与计分规则见 [使用说明](使用说明.md)。

## 从源码构建

需要 Node.js 22 或更高版本。克隆本仓库后，在含有 `package.json` 的目录执行：

```sh
npm ci
npm run package
```

`dist/chrome` 和 `dist/firefox` 为可加载目录，`releases` 内为两个浏览器包，Chrome 和 Edge 共用同一目录。构建无需访问上游仓库或发行包。开发时运行 `npm run dev`，修改后在扩展管理页重新加载并刷新工作区。每次构建都会替换 `dist`，因此请直接编辑 `src` 和 `public`。运行 `npm test` 执行测试。

仓库结构：`src/` 源码、`public/` 静态资源与多语言、`scripts/` 构建与测试脚本、`tests/` 测试。

## 致谢

基于 [已有项目](https://github.com/jackyr/simple-chat-hub-extension/) ，ChatCouncil 对交互协作机制做了大幅修改，感谢原作者的上游工作。工程来源与保留部分见 [来源说明](NOTICE.md)。
