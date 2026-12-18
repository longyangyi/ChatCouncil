# ChatCouncil · AI评审团

ChatCouncil 让多个**网页端AI**回答同一个问题，指挥它们互相评价、各自整合，最终输出最优秀模型的整合稿

## 安装步骤

1. 到右侧 [Release](https://github.com/longyangyi/ChatCouncil/releases) 页面，下载对应浏览器的插件
2. Chrome 地址栏打开 `chrome://extensions`，Edge 地址栏打开 `edge://extensions`，开启右上角或左下角「开发者模式」。点「加载已解压的扩展程序」，选中解压后的文件夹，或者直接把插件拖进浏览器
4. Firefox：地址栏打开 `about:debugging#/runtime/this-firefox`，点「临时载入附加组件」，选中解压目录里的 `manifest.json` 即可

## 使用教程

1. **初答**：统一提问所有模型，并排查看各个初步回答
2. **互评与结果**：每个模型收到匿名编号的初答，输出排名、简评和各自的整合稿，最终评审区汇总分数，选择最优答案

## 致谢

基于 [已有项目](https://github.com/jackyr/simple-chat-hub-extension/) ，ChatCouncil 对交互协作机制做了大幅修改，感谢原作者的上游工作
