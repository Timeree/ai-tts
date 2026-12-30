# DeepSeek 开放平台 TTS API

官方文档：https://api-docs.deepseek.com/api/tts/ 、https://api-docs.deepseek.com/guides/tts/

## HTTP 直连

`POST https://api.deepseek.com/v1/tools/tts`

Headers：
- `Authorization: Bearer <DeepSeek API Key>`
- `Content-Type: application/json`

Body：
| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `text` | 是 | 要朗读的文本，不能为空；上限 10,000 billed chars / 64 KiB body |
| `voice_id` | 否 | `stella`（女，默认）或 `tide`（男） |
| `format` | 否 | `wav`（默认，`audio/wav`）或 `pcm`（16-bit signed mono 24 kHz，`audio/pcm`） |
| `filter_markdown` | 否 | 是否先去掉 Markdown，默认 `true` |

响应：200 直接流式返回音频；失败为 JSON 错误。常见状态：
- `400` 无可读文本或内容审核（`Content Exists Risk`）
- `429` 并发超过账号上限（50 个进行中请求）
- `503` 服务繁忙，可重试
- `504` 合成超时

计费：$0.45 / 10,000 chars（限时 5 折 $0.225）；中文汉字按 2 字符计，其它字母数字空格按 1 字符计。最长 30 分钟音频/请求；不支持语速、断点续传。

## WebSocket 流式

`wss://api.deepseek.com/v1/tools/tts?voice_id=stella&format=pcm&filter_markdown=true`

- WebSocket `format`：默认 `pcm`，也可 `opus`（裸 Opus packets，非 Ogg）。CLI 合成 PCM 后根据 `--format opus` 封装标准 Ogg Opus。
- 鉴权：Header `Authorization: Bearer <key>`，或子协议 `Sec-WebSocket-Protocol: tts, bearer.<key>`。
- 客户端发送：
  - `{"event":"text","text":"..."}`（可分片）
  - `{"event":"finish_text"}`
- 服务端返回二进制音频帧；结束文本 `{"event":"finish","code":"success","message":"..."}`（错误码如 `invalid_input`、`content_filter`、`input_timeout`、`service_error`）。
- 限：60s 内无文本结束、会话最长 30 分钟、10,000 billed chars / 64 KiB；服务端每 25s ping。

## 音色语言

- `stella` / `tide`：zh、yue、en、ja、ko、ms、ar、id、th、vi，自动按文本检测，无 language 参数。

## CLI 对应

```bash
export DEEPSEEK_API_KEY=sk-...
aitts voices deepseek-api
aitts say -p deepseek-api --voice stella "你好" -o out.wav
aitts say -p deepseek-api --no-filter-markdown "**Markdown**" -o out.mp3
```
CLI 对长文本自动按标点分段为 4000 字符内，逐段请求 `format=pcm` 后拼接并包 WAV（避免 10k 字符上限）。
