# ai-tts

把主流 AI 软件内置的音频生成接口抽出来做成统一 CLI。当前内置 provider：

| Provider | 说明 | 鉴权 | 音色 |
| --- | --- | --- | --- |
| `doubao` (`db`) | 豆包 App/Web VoiceGenie TTS（**免登录**） | 无（混合音色需 Cookie） | 内置 372 个实测可用 `style_id`（默认 `zh_female_wenroutaozi_uranus_bigtts`），支持混音 |
| `deepseek-app` (`ds`) | DeepSeek App/网页内置朗读 TTS（免费账号） | `userToken` | `mira` 贝壳 / `echo` 白浪 / `stella` 海星 / `tide` 暗潮 |
| `deepseek-api` (`ds-api`) | DeepSeek 开放平台 `/v1/tools/tts` | API Key（计费） | `stella` / `tide` |

## 安装

```bash
# 需要 Node.js >= 22（内置 `fetch`、`WebSocket`）
npm install -g https://github.com/Timeree/ai-tts.git
aitts --help

# 源码开发
cd repo/ai-tts
# 可选：MP3/Ogg/Opus 等转换或播放需要 ffmpeg；`--play` 需要 ffplay 或 mpv
```

## 快速开始

```bash
# 豆包（免登录，直接可合成）
aitts say -p doubao "你好，这是豆包语音" -o out.wav
aitts say -p doubao --rate 1.2 --pitch 0.5 --voice zh_female_taozi_conversation_v4_wvae_bigtts "测试" -o out.mp3
aitts say -p doubao -f novel.txt --split 400 -o novel.wav   # 长文本自动分段合成
aitts voices doubao          # 372 个实测可用音色（含 id/名称/性别/标签/语种）
aitts voices doubao 御姐     # 关键词过滤，例如：撩人御姐 ICL_e6bae51d37fe
aitts voices doubao --offline # 只读本地表，不访问网络
aitts say -p doubao -v ICL_e6bae51d37fe "嗨，我是撩人御姐。" -o out.wav
aitts demo doubao -o demo.wav

# 豆包原生音色混合（登录需本地提供豆包 Cookie）
aitts login doubao                     # 从 stdin 读取 Cookie
aitts mix 撩人御姐:3 魅力苏菲:2 --preview -o preview.mp3  # 试听 60:40，不修改默认音色
aitts mix 撩人御姐:3 魅力苏菲:2                         # 创建并设为 CLI 默认豆包音色
aitts say -p doubao "混合音色测试" -o mix.wav

aitts providers
aitts voices                             # 未配置 token 时显示内置音色表
aitts login deepseek-app <userToken>     # 写入 ~/.config/aitts/config.json（或 stdin）
aitts voices                             # 在线拉取账号当前音色
aitts demo mira -o mira.mp3              # 公开试听 CDN（无需登录）

# 朗读已有会话消息（DeepSeek App）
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
aitts config get deepseekApp.token             # 自动隐藏
aitts config get deepseekApp.token --show-secrets
aitts config unset deepseekApp.voice
aitts config path

# 自检
aitts doctor --json
aitts doctor --offline                         # 不探测网络

# 从 git 更新
aitts update                  # 拉取当前分支最新代码（要求工作区干净）
aitts update --check          # 仅检查是否有更新
```

## 常用参数

```
-p, --provider db|ds|ds-api  选择 provider（doubao / deepseek-app / deepseek-api）
-v, --voice <id>             音色（doubao 为 style_id）
    --rate <n>               语速（doubao 0.7-2.0，默认 1）
    --pitch <n>              音调（doubao -3..3，默认 0）
    --language <code>        语言（默认 zh）
    --split <n>              豆包长文本自动分段长度（默认 400 字符）
    --cookie <str>           豆包登录 Cookie（混音/在线音色表）
    --name <str>             混合音色名称
    --preview                混音试听
-o, --out <path|->           输出文件或 stdout；扩展名 .mp3/.ogg/.m4a/.flac 自动 ffmpeg 转码
-f, --file <path>            从文件读文本
-s, --session <id>           DeepSeek 会话 id
-m, --message <id>           消息 id
    --format wav|pcm|mp3|ogg|opus|m4a|flac|aac    默认 24kHz 单声道 WAV
    --model <type>           say 临时会话模型（默认 default）
    --filter-markdown        deepseek-api 朗读前过滤 Markdown（默认 true）
    --play                   调用 ffplay/mpv 播放
    --json                   输出结果 JSON
    --verbose                打印请求调试信息（不打印 token/ticket 原文）
    --offline                语音目录/自检不访问网络
    --show-secrets           显示配置中的密钥/Token/Cookie
```

## 环境变量

```bash
DOUBAO_COOKIE         # 豆包登录 Cookie（也支持 AITTS_DOUBAO_COOKIE，用于混音/音色表）
AITTS_DS_TOKEN        # DeepSeek App userToken（也支持 DEEPSEEK_USER_TOKEN）
AITTS_DS_API_KEY      # DeepSeek 开放平台 key（也支持 DEEPSEEK_API_KEY）
AITTS_PROVIDER        # 默认 provider
AITTS_VOICE           # 默认音色
AITTS_CONFIG          # 覆盖配置文件路径（默认 ~/.config/aitts/config.json）
```

## 注意事项

- `doubao` 走 `wss://frontier-audio-web-ws.doubao.com/api/v2/sami/voicegenie`（公开 `api_app_key`），无需登录即可合成；旧 `ws-samantha` 游客受限（`tourist reach limited`）。
- `doubao` 内置 372 个实测可用音色（中文 323 + 英文 61 - 12 个双语共用 `style_id`；含 `撩人御姐 ICL_e6bae51d37fe`）；`aitts voices doubao <关键词>` 可过滤。长文本默认自动按标点/字符上限（400）分段合成并拼接，`--split` 可调；分段间隔发送避免丢段。
- `aitts mix` 使用豆包原生混音，支持 2–3 个音色，可用名称或 `style_id`。权重自动换算为合计 100% 的整数比例；不填则均分。试听和创建均需登录 Cookie。
- `aitts update` 需要 Git 源码目录和可访问远程；有已跟踪或未跟踪改动时拒绝更新，只允许快进，分叉时保留现场。`--check` 只检查，`--json` 输出机器可读结果。
- PCM/WAV 不依赖 ffmpeg；其他封装与格式转换按需要使用 ffmpeg。源代码和凭证无需复制到已发布的 npm 包，npm 包本身也不包含测试文件。
- `deepseek-app` 的 ticket 一次性有效，CLI 每次合成都重新取票。
- `deepseek-app` 的 TTS 按 `chat_session_id + message_id` 在服务端取原文，不能直接传任意文本；`say` 会自动建临时会话并尝试朗读该消息。
- `deepseek-app` 的 `userToken` 从已登录的 `chat.deepseek.com` 的 `localStorage.userToken.value` 获取（64 字符不透明串）；App 登录态需自行抓包或导出。
- `config get/list` 隐藏密钥、Token、Cookie；有意显示时加 `--show-secrets`。配置文件仅当前用户可读写。
- 接口协议完整文档见 [docs/doubao.md](docs/doubao.md)、[docs/deepseek-app.md](docs/deepseek-app.md) 与 [docs/deepseek-api.md](docs/deepseek-api.md)。
