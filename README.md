# 语音朗读 · Hana v2 App

![语音朗读](assets/readme/hero.svg)

AI 回复下方的小喇叭与自动朗读。独立于语音输入，只做朗读。管理界面是一张独立卡片，不占用 Hana 设置页。

## 功能

- **小喇叭与自动朗读**：AI 回复下方一键朗读，朗读中变成终止按钮；
  顶栏一个自动朗读开关，开启是小喇叭，关闭是带斜线的喇叭。
  自动朗读只读当前会话里刚生成的那条回复，切换会话立即停止。
- **云端 TTS 方案**：内置豆包语音，另支持 OpenAI、DeepSeek、Mistral、ElevenLabs、DashScope、
  Qwen Audio、火山引擎、MiMo、Step、Fish Audio 等协议；卡片里添加、编辑、启停、切换方案，
  自动获取各供应商的模型与音色列表（豆包 400+ 音色全量可搜）。
- **朗读策略**：语速、朗读范围、代码/链接/数字/停顿处理、情绪、性格与智能朗读，
  让朗读有轻重缓急；MOOD 等内部块不读。
- **稳定与快速生成**：音频缓存、清理与诊断；分段流式生成，首段更短优先出声，
  后续在播放同时继续合成并无缝衔接。

## 安装

把本仓库打包成 Hana App zip 后安装，或直接放入 `<HANA_HOME>/apps/voice-reader`。

Release 里的 `voice-reader-<版本>.zip` 就是可直接导入的安装包。

## 结构

```
index.js        入口：媒体适配器、能力源、朗读路由
manifest.json   capabilities、contributes（卡片、朗读按钮、供应商）
ui/             管理卡片（card.html / card.css / card.js）
voice/          TTS 协议、朗读策略、情绪、缓存、分句
patch/          注入脚本 + 共用的 hana-patch 组件副本
tests/          node:test 单元测试
```

## 宿主补丁

只做一件事：往 Hana 聊天页 `</body>` 前注入一行自己的脚本，
界面改造全部由脚本在 DOM 上完成，**不改宿主打包代码**。
定位逻辑在共用组件 `tools/hana-patch`（仓库外），按锚点识别页面、
不写死路径，Hana 升级换渲染器目录后重新执行即可。

## 兼容

- Hana `1.5.118-beta` 起，已在 `1.6.2-beta` 实测。
- 与语音输入完全独立：不同仓库、不同注入标记、不共用本地服务与端口。

## 说明

云端方案需要自备 API Key，密钥只保存在本机 App 存储中，界面只显示是否已保存。
