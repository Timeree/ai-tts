# 豆包（Doubao App / Web）TTS 协议与音色混合

> 调研日期：2026-12-29。结论：豆包 App/Web 的语音合成走 **VoiceGenie** WebSocket 协议，**无需登录**（公共 `api_app_key` + 随机设备参数即可，已实测输出 24kHz PCM）；「音色混合」由账号侧接口生成混合音色 `style_id`，需要登录 Cookie。

## 1. 免登录语音合成（VoiceGenie SAMI 协议）

### 1.1 端点与查询参数

```
wss://frontier-audio-web-ws.doubao.com/api/v2/sami/voicegenie
  ?api_app_key=GOqQpfo1fO7slHv8
  &namespace=VoiceGenie
  &aid=497858&real_aid=497858
  &device_platform=web&version_code=20800&pkg_type=release_version
  &pc_version=3.9.0&samantha_web=1&use-olympus-account=1
  &region=CN&sys_region=CN
  &device_id=<16位数字>&web_id=<19位数字>&tea_uuid=<同web_id>&web_tab_id=<uuid>
```

- 不需要 Cookie/Token；`api_app_key` 是前端公开常量（企业版为另一个 key，见 Web bundle）。
- 同一账号/设备的 App 端也走 `/api/v2/sami/voicegenie`（或旧版 `/api/v1/ws`）。

### 1.2 帧格式（二进制 Protobuf）

请求 `WebSocketRequest`：

| field | 类型 | 含义 |
| --- | --- | --- |
| 1 | string | token（可空） |
| 2 | string | appkey = `GOqQpfo1fO7slHv8` |
| 3 | string | namespace = `VoiceGenie` |
| 4 | string | version（可空） |
| 5 | string | event |
| 6 | string | payload（JSON 字符串，oneof） |
| 7 | bytes | data（oneof） |
| 8 | string | task_id |
| 9 | uint64 | seq_id |
| 10 | string | session_id |

响应 `WebSocketResponse`：

| field | 类型 | 含义 |
| --- | --- | --- |
| 1 | string | task_id |
| 2 | string | message_id |
| 3 | string | namespace |
| 4 | string | event |
| 5 | int32 | status_code（`20000000` = OK） |
| 6 | string | status_text |
| 7 | string | payload（JSON 字符串） |
| 8 | bytes | data（音频 PCM） |
| 9 | uint64 | seq_id |
| 10 | string | session_id |
| 11 | string | log_id |

### 1.3 交互流程

1. 连接后发送 `event="StartTask"` → 收到 `event="TaskStarted"`，记录 `task_id`。
2. 发送 `event="StartSession", payload=JSON.stringify(session)` → 等待 `event="SessionStarted"`（失败为 `SessionFailed`）。
3. 发送 `event="BidirectionalTTS", payload=JSON.stringify({ "text": "..." })`，可连续发送多段；随后发送 `event="EndTTS"`。
4. 服务端返回若干 `event="TTSResponse"`（`data` 为音频分片），最后 `event="TTSEnded"`（payload `{"no_content":false}`）；无内容时为 `no_content:true`。
5. 期间还会有 `event="TTSSentenceStart"` / `TTSSentenceEnd"`（payload 含文本与时间信息）。

### 1.4 StartSession payload

```json
{
  "business": 1,
  "conversation_id": "",
  "request_type": 5,
  "enable_text_reading": true,
  "interrupt_type": 0,
  "query_mode": 2,
  "chat": {
    "bot_id": "", "conversation_id": "", "question_id": "0",
    "message_id": "", "new_conversation": true, "extra": {}
  },
  "tts": {
    "speaker": "zh_female_wenroutaozi_uranus_bigtts",
    "audio_config": { "bit_rate": 32000, "format": "pcm", "sample_rate": 24000 },
    "extra": {
      "cache_config": { "text_type": 1, "use_cache": true },
      "network_level": 7,
      "post_process": { "pitch": 0, "speech_rate": 1 },
      "music_ext_for_tts": ""
    }
  },
  "extra": {
    "enable_text_simple_report": true,
    "enable_section_report": true,
    "enable_card_simple_report": true,
    "enable_image_asr_ctx": true,
    "disable_markdown_filter": true,
    "enable_asr_audio_context": false,
    "is_server_error_retry": false,
    "extra": "{\"post_process\":{\"pitch\":0,\"speech_rate\":1},\"cache_config\":{\"text_type\":1,\"use_cache\":true},\"music_ext_for_tts\":\"\",\"network_level\":7}"
  }
}
```

- `request_type=5` 为 TEXT_TTS（4=TTS，7=TTS_RETRY）。
- `tts.speaker` 填音色的 `style_id`（App 的 `SpeakerVoice.style_id`）。
- `audio_config.format` 支持 `pcm`（返回 24kHz 单声道 s16le 裸 PCM）与 `ogg_opus`（返回 Ogg Opus 容器，24kHz→48kHz）；实测 `pcm` 最方便。
- `tts.extra.post_process.speech_rate` 控制语速（App 范围 0.7–2.0，1 为原速）；`pitch` 控制音调（App 范围 -3..3，0 为原调）。CLI 映射 `--rate` / `--pitch`。
- 传入已验证 `style_id` 即可合成对应音色；未识别的 style 会回退默认音色且不报错（完整表见 1.6）。

### 1.5 长文本与自动分段

- VoiceGenie 支持长文本单次输入（实测 1100/2750 字可返回音频），但长任务耗时很长，且老实现会因客户端 keepalive ping 超时断开；因此 CLI 默认**自动分段合成**：
  - `splitText` 按 `。！？!?；;` 及换行切句，再按字符数上限（默认 `--split 400`）合并成段；无标点长句按字符硬切。
  - 同一 session 顺序发送多段 `BidirectionalTTS`（每段间隔 40ms，实测间隔 0 会丢段），最后发一次 `EndTTS`；服务端把各段音频按顺序流式返回，CLI 拼接全部 PCM 后包 WAV。
  - 实测 300 字文本：单次请求 131.71s vs 5 段×60 字 131.67s（时长一致）；720 字自动分 2 段约 12.7s 完成；1920 字自动分 5 段约 86s 完成。
- 结果元数据（`--json`）包含 `meta.chunks` 与 `meta.taskId`。

### 1.6 完整音色目录（372 个实测可用）

豆包 Web 端 `/alice/user_voice/recommend` 在带齐公共 query 参数（`aid=497858&device_platform=web&version_code=20800&pc_version=3.51.5&region=CN&samantha_web=1`）时会返回完整音色目录：`recommend_type=1` 分页返回全部（中文 324 个、英文 61 个，按 `style_id` 去重后 373 个）。实测 372 个可正常合成；`BV700_streaming`（阳光女声）服务端返回 `no_content`，已从内置表排除。

- 豆包 App/Web 的 `style_id` **不等于**火山引擎文档里的 `voice_type`；大量官方 ID（如 `zh_female_gaolengyujie_*`）会被服务端回退到默认音色。常见对应关系：
  - 高冷御姐：`zh_female_leidian_conversation_wvae_bigtts`
  - 妩媚御姐：`ICL_da05661f8c64`
  - 性感御姐：`ICL_f197cd5eb232`
  - 撩人御姐：`ICL_e6bae51d37fe`
  - 甜心小美：`ICL_bad46416a2b7`
  - 温柔桃子（默认）：`zh_female_wenroutaozi_uranus_bigtts`
- 完整表（含 `voiceId`、名称、性别、标签、语种）内置于 `src/providers/doubao-voices.mjs`：中文女声 143、中文男声 181、英文 61（与中文共用 12 个 `style_id`）。
- `aitts voices doubao` 列出全部音色，支持关键词过滤：`aitts voices doubao 御姐`、`aitts voices doubao 撩人御姐`。
- 配置登录 Cookie 后 CLI 会在线刷新 `/alice/user_voice/recommend`（可含账号 UGC/复刻音色）；无 Cookie 时使用内置离线表。

## 2. 旧版 WebSocket（游客配额受限）

```
wss://ws-samantha.doubao.com/samantha/audio/tts
  ?speaker=<style_id>&format=aac|pcm&speech_rate=<int>&pitch=<int>
  &language=zh&aid=497858&version_code=20800&device_platform=web
  &pkg_type=release_version&device_id=...&web_id=...&tea_uuid=...&web_tab_id=...
  &samantha_web=1&use-olympus-account=1
```

- 文本帧：客户端发 `{"event":"text","text":"..."}`、`{"event":"finish"}`；服务端发 `open_success`/`sentence_start`/`sentence_end`/`finish`，二进制帧为音频。
- 未带 Cookie：`{"code":710012001,"message":"login invalid"}`（握手直接 200 JSON）。
- 带游客 `ttwid`：握手成功，但合成返回 `{"code":710022013,"message":"tourist reach limited"}`。
- 需要登录 Cookie（`sessionid`、`sid_guard`、`uid_tt` 等）才能稳定使用。CLI 已改用 VoiceGenie（免登录）。

## 3. 音色混合（Doubao App「混合音色」）

`aitts mix` 调用豆包原生接口，不叠加多条音轨。接收 2–3 个不同音色（目录名称或 `style_id`）。权重全部省略时均分；否则每个音色都要填正数（可用小数），如 `3:2` 换算为 `60%:40%`。受接口限制，整数百分比合计 100，每个音色至少占 1%。试听与创建使用同一套比例计算，均需登录 Cookie。

### 3.1 音色列表

- `POST /alice/user_voice/recommend?aid=497858&device_platform=web&version_code=20800&pc_version=3.51.5&region=CN&samantha_web=1`
  Body：`{"page_index":1,"page_size":100,"recommend_type":1,"language_code":"zh"}` 分页返回全部中文音色；英文传 `language_code:"en"`。
  返回 `ugc_voice_list`（每项含 `id`(voice_id)、`style_id`、`name`、`icon`、`preview.preview_audio/preview_text`、`tag_list`、`language_code`、`style_id_phone_call` 等）及 `has_more`。
- 实测带公共 query 参数可匿名返回完整目录；CLI 已内置离线表，配 Cookie 后可在线刷新（含账号 UGC/复刻音色）。
- 旧版 Web tab：`recommend_type=10` + `tab_key` 为 `female`/`male`/`characters`/`accent`；`recommend_type=1` 已覆盖全部官方音色。
- 其它：`POST /alice/user_voice/tab`、`POST /alice/user_voice/pgc_voice_list`、`POST /alice/user_voice/list`（我的复刻音色）。
- 内置表包含 `BV*_streaming` 音色（仅排除服务端无音频的 `BV700_streaming`）。

### 3.2 试听混合音色

`POST /alice/audio/conf_preview_create`

```json
{
  "pitch_f64": 0,
  "speech_rate_f64": 1,
  "bot_language": "zh",
  "voice_list": [
    { "voice_id": "104", "style_id": "zh_female_wenroutaozi_uranus_bigtts", "percentage": 60 },
    { "voice_id": "2341563809026", "style_id": "zh_male_ahu_conversation_wvae_bigtts", "percentage": 40 }
  ]
}
```

- 字段名来自 App 序列化模型 `MixPreviewCreateRequest`（`pitch_f64`, `speech_rate_f64`, `bot_language`, `voice_list`）。
- `voice_list` 项为 `MixPreviewVoiceItemRequest`：`voice_id`（目录中的 `id`，如温柔桃子为 `"104"`）、`style_id`（官方音色 `style_id`）、`percentage`（整数百分比，总和 100）。CLI 会根据内置音色表自动填 `voice_id`。
- 响应的 `audio_url` 用于下载试听音频。`--preview -o preview.mp3` 不创建或切换 CLI 的默认音色。

### 3.3 创建混合音色

`POST /alice/audio/conf_create_bot_voice`

```json
{
  "voice_list": [ { "voice_id": "", "style_id": "...", "percentage": 60 }, { "voice_id": "", "style_id": "...", "percentage": 40 } ],
  "pitch": 0,
  "speech_rate": 10,
  "pitch_f64": 0,
  "speech_rate_f64": 1,
  "bot_language": "zh"
}
```

- `pitch`/`speech_rate` 为整数，等于 f64 值 × 10（`pitch_f64` 取 -3..3，`speech_rate_f64` 取 0.7..2.0）。
- 返回 `SpeakerVoice`（含 `style_id`、`mix_voice_list`、`pitch_f64`、`speech_rate_f64`、`extra` 等）。
- CLI 记录最新的混合音色、实际比例和 `SpeakerVoice.extra`，并设为默认豆包音色。后续 `aitts say -p doubao` 使用该 `style_id` 和附加参数；`--rate`、`--pitch` 可覆盖保存值。显式选择其他音色时不会套用混合参数。

### 3.4 保存 / 查询

- `POST /alice/audio/conf_save_user_bot_voice`
  Body：`voice_id`, `bot_id`, `voice_list`, `pitch`, `speech_rate`, `pitch_f64`, `speech_rate_f64`, `bot_language`, `enter_method`, `preview_voice`
- `POST /alice/audio/conf_detail`：`{voice_id, bot_language, bot_id}`

### 3.5 登录 Cookie

在已登录的 `www.doubao.com` 获取 Cookie 请求头（至少包含 `sessionid`、`sid_guard`、`uid_tt`，可整串复制）：

```bash
aitts login doubao  # 从 stdin 读取 Cookie
aitts mix 撩人御姐:3 魅力苏菲:2 --preview -o preview.mp3
aitts mix 撩人御姐:3 魅力苏菲:2
aitts say -p doubao "你好" -o mix.wav
```

不要把 Cookie 写入仓库、脚本或 shell 命令历史；结束登录态时可用 `aitts config unset doubao.cookie` 清除本地配置。

## 4. CLI 对应

```bash
# 免登录合成（VoiceGenie）
aitts say -p doubao "你好世界" -o out.wav
aitts say -p doubao --rate 1.2 --pitch 0.5 -v zh_female_taozi_conversation_v4_wvae_bigtts "测试" -o out.mp3
aitts say -p doubao -f novel.txt --split 400 -o novel.wav    # 自动分段合成
aitts voices doubao
aitts demo doubao -o demo.wav

# 音色混合（需登录 Cookie）
aitts login doubao '<cookie>'
aitts mix zh_female_wenroutaozi_uranus_bigtts:60 zh_male_ahu_conversation_wvae_bigtts:40
aitts mix --preview zh_female_wenroutaozi_uranus_bigtts zh_male_ahu_conversation_wvae_bigtts
```

输出根据 `--format` 或文件后缀选择 `wav`、`pcm`、`mp3`、`ogg`、`opus`、`m4a`、`flac`、`aac`。默认 WAV 为 24 kHz 单声道；PCM/WAV 之外需要 ffmpeg。
