# ai-tts

把主流 AI 软件内置的音频生成接口抽出来做成统一 CLI。当前内置 DeepSeek 两个 provider：

| Provider | 说明 | 鉴权 | 音色 |
| --- | --- | --- | --- |
| `deepseek-app` (`ds`) | DeepSeek App/网页内置朗读 TTS（免费账号） | `userToken` | `mira` 贝壳 / `echo` 白浪 / `stella` 海星 / `tide` 暗潮 |
| `deepseek-api` (`ds-api`) | DeepSeek 开放平台 `/v1/tools/tts` | API Key（计费） | `stella` / `tide` |

## 安装

```bash
# 需要 Node.js >= 22（内置 fetch/WebSocket）
cd repo/ai-tts
npm link            # 或直接 node bin/aitts ...
# 可选：mp3/ogg 转换需要 ffmpeg；--play 需要 ffplay 或 mpv
```

## 快速开始

```bash
aitts providers
aitts voices                             # 未配置 token 时显示内置音色表
aitts login deepseek-app <userToken>     # 写入 ~/.config/aitts/config.json（或 stdin）
aitts voices                             # 在线拉取账号当前音色
aitts demo mira -o mira.mp3              # 公开试听 CDN（无需登录）

# 朗读已有会话消息（最稳定）
aitts read -s <chat_session_id> -m <message_id> -o reply.wav
aitts last -s <chat_session_id> -o last.wav      # 自动取会话最后一条消息

# 任意文本（deepseek-app 会临时建会话并走 completion；deepseek-api 直接请求）
aitts say "你好，这是测试语音" -o out.wav
aitts say -f novel.txt --voice echo -o out.mp3
cat text.txt | aitts say - --format wav -o out.wav

# 开放平台
export DEEPSEEK_API_KEY=sk-...
aitts say -p deepseek-api --voice stella "Hello" -o hello.wav
aitts voices deepseek-api

# 播放
aitts demo mira --play
aitts say "测试播放" --play

# 配置
aitts config set deepseekApp.voice echo
aitts config set deepseekApp.token <token>
aitts config get deepseekApp.voice
aitts config unset deepseekApp.voice
aitts config path

# 自检
aitts doctor --json
```

## 常用参数

```
-p, --provider ds|ds-api     选择 provider
-v, --voice <id>             音色（deepseek-app 会先 POST /chat/tts/voice）
-o, --out <path|->           输出文件或 stdout；扩展名 .mp3/.ogg/.m4a/.flac 自动 ffmpeg 转码
-f, --file <path>            从文件读文本
-s, --session <id>           DeepSeek 会话 id
-m, --message <id>           消息 id
    --format wav|pcm|opus    默认 wav；pcm 输出 24kHz s16le；opus 为裸 Opus 包/转码
    --model <type>           say 临时会话模型（默认 default）
    --filter-markdown        deepseek-api 朗读前过滤 Markdown（默认 true）
    --play                   调用 ffplay/mpv 播放
    --json                   输出结果 JSON
    --verbose                打印请求调试信息（不打印 token/ticket 原文）
```

## 环境变量

```bash
AITTS_DS_TOKEN        # DeepSeek App userToken（也支持 DEEPSEEK_USER_TOKEN）
AITTS_DS_API_KEY      # DeepSeek 开放平台 key（也支持 DEEPSEEK_API_KEY）
AITTS_PROVIDER        # 默认 provider
AITTS_VOICE           # 默认音色
AITTS_CONFIG          # 覆盖配置文件路径（默认 ~/.config/aitts/config.json）
```

## 注意事项

- `deepseek-app` 的 ticket 一次性有效，CLI 每次合成都重新取票。
- `deepseek-app` 的 TTS 按 `chat_session_id + message_id` 在服务端取原文，不能直接传任意文本；`say` 会自动建临时会话并尝试朗读该消息。
- `deepseek-app` 的 `userToken` 从已登录的 `chat.deepseek.com` 的 `localStorage.userToken.value` 获取（64 字符不透明串）；App 登录态需自行抓包或导出。
- 接口协议完整文档见 [docs/deepseek-app.md](docs/deepseek-app.md) 与 [docs/deepseek-api.md](docs/deepseek-api.md)。
