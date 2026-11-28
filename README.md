# 语音朗读 · Hana v2 App

![语音朗读](assets/readme/hero.svg)

AI 回复下方的小喇叭与自动朗读。独立于语音输入，只做朗读。管理界面是一张独立卡片，不占用 Hana 设置页。

## 功能

- **小喇叭与自动朗读**：AI 回复下方一键朗读，朗读中再点即停止；输入框旁有自动朗读开关，
  开是小喇叭，关是带斜线的喇叭。
- **云端 TTS 方案**：内置豆包语音，另支持 OpenAI、DeepSeek、Mistral、ElevenLabs、DashScope、
  Qwen Audio、火山引擎、MiMo、Step、Fish Audio 等协议；卡片里添加、编辑、启停、切换方案，
  自动获取各供应商的模型与音色列表。
- **朗读策略**：语速、朗读范围、代码/链接/数字/停顿处理、情绪、性格与智能朗读，
  让朗读有轻重缓急。
- **稳定与快速生成**：音频缓存、清理与诊断；分段流式生成，首段优先、后续衔接，首字更快。

## 目录

```
work/apps/voice-reader/    App 源码（manifest、入口、卡片、TTS 协议、流式播放）
```

## 安装

把 `work/apps/voice-reader` 打包成 Hana App zip 后安装，或在开发环境直接放入
`<HANA_HOME>/apps/voice-reader`。

## 兼容

- Hana `1.5.118-beta` 起。
- 与语音输入完全独立，不共用本地服务与端口。

## 说明

云端方案需要自备 API Key，密钥只保存在本机 App 存储中，界面只显示是否已保存。
