# 电话流式宿主补丁

适用：Hana `1.6.22-beta` + 语音朗读 `0.0.3.1`。

Hana `1.6.22` 默认不会把 App 注册的 `speech` 描述字段透传给运行时适配器，
并且要求流式适配器必须实现 `synthesizeStream`；语音朗读只有 `submit`，
所以模型不会出现在「电话 → 流式声音」列表里。

本补丁只改 Hana 安装目录下的两个文件：

- `app-host-entry.js`：透传 `speech` 描述字段；
- `bundle/index.js`：
  - 描述字段列表加入 `"speech"`；
  - 没有 `synthesizeStream` 时，用 `submit` 生成音频再按 64KB 分块回放；
  - 从 WAV 文件头读取采样率；
  - 试听改用 `preferFormats`，兼容只支持 WAV 的模型。

## 用法

```powershell
$root = "C:\Users\<用户>\.hanako\artifacts\server\<版本目录>"
$backup = "D:\AI\OH-Workspace\_temp\work\Daily\<日期>\hana-tts\backup"
node host-patch/apply.mjs $root $backup
```

脚本会先把原文件备份到 `$backup`，对临时文件执行 `node --check`，通过后才替换。
重复执行会检测「已打补丁」并跳过。

然后重启 `hana-server.exe` 的根进程（命令行含 `bootstrap.js` 的那个），
HanaAgent 会在约 10–15 秒内自动拉起。

## 注意

- 每次 Hana 升级都会换新的 `artifacts\server\<版本目录>`，补丁不会自动跟着走，
  需要对新版本目录重新执行；
- 备份目录要按 Hana 版本区分，避免用旧版本备份覆盖新版本；
- 补丁只适用于 Hana `1.6.22-beta` 的 bundle 结构；版本变化后如果锚点匹配失败，
  脚本会报错退出，不会写坏文件。

## 验证

`GET /api/media/providers?capability=speech_generation` 中 `voice-reader` 的模型应为：

- `adapterAvailable=true`
- `streaming=true`

试听接口 `/api/media/speech/preview` 对 MiMo 返回 `audio/wav`，
对内置豆包返回 `audio/mpeg`。

## 回滚

用 `$backup` 里对应版本的两个备份文件覆盖回 Hana 安装目录，再重启 Hana。
