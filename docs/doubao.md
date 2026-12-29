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
- 实测：仅 `zh_female_wenroutaozi_uranus_bigtts`（默认）、`zh_female_taozi_conversation_v4_wvae_bigtts`、`zh_male_ahu_conversation_wvae_bigtts` 等部分 style 生效；未识别 style 会回退默认音色。

### 1.5 长文本与自动分段

- VoiceGenie 支持长文本单次输入（实测 1100/2750 字可返回音频），但长任务耗时很长，且老实现会因客户端 keepalive ping 超时断开；因此 CLI 默认**自动分段合成**：
  - `splitText` 按 `。！？!?；;` 及换行切句，再按字符数上限（默认 `--split 400`）合并成段；无标点长句按字符硬切。
  - 同一 session 顺序发送多段 `BidirectionalTTS`（每段间隔 40ms，实测间隔 0 会丢段），最后发一次 `EndTTS`；服务端把各段音频按顺序流式返回，CLI 拼接全部 PCM 后包 WAV。
  - 实测 300 字文本：单次请求 131.71s vs 5 段×60 字 131.67s（时长一致）；720 字自动分 2 段约 12.7s 完成；1920 字自动分 5 段约 86s 完成。
- 结果元数据（`--json`）包含 `meta.chunks` 与 `meta.taskId`。

### 1.6 免登录可用音色（实测 25 个）

对 230+ 个官方 Volcengine 音色 ID 逐个调用 VoiceGenie 验证，以下 25 个会生成独立音色（其余多数回退到默认音色 `zh_female_wenroutaozi_uranus_bigtts`）。`aitts voices doubao` 内置该表；配置 Cookie 后同时请求 `/alice/user_voice/recommend` 获取账号完整列表。

| style_id | 名称 | 性别 | 语种 |
| --- | --- | --- | --- |
| zh_female_wenroutaozi_uranus_bigtts | 温柔桃子（默认） | 女 | zh |
| zh_female_wenroutaozi_v2_mars_bigtts | 温柔桃子 v2 | 女 | zh |
| zh_female_taozi_conversation_v4_wvae_bigtts | 桃子 | 女 | zh |
| zh_male_ahu_conversation_wvae_bigtts | 阿虎 | 男 | zh |
| zh_female_maomao_conversation_wvae_bigtts | 文静毛毛 | 女 | zh |
| zh_female_sophie_conversation_wvae_bigtts | 魅力苏菲 | 女 | zh |
| zh_female_kailangjiejie_moon_bigtts | 开朗姐姐 | 女 | zh |
| zh_female_qingchezizi_moon_bigtts | 清澈梓梓 | 女 | zh |
| zh_female_qinqienvsheng_moon_bigtts | 亲切女声 | 女 | zh |
| zh_female_tianmeixiaoyuan_moon_bigtts | 甜美小源 | 女 | zh |
| zh_female_tianmeiyueyue_moon_bigtts | 甜美悦悦 | 女 | zh |
| zh_female_wenrouxiaoya_moon_bigtts | 温柔小雅 | 女 | zh |
| zh_female_xinlingjitang_moon_bigtts | 心灵鸡汤 | 女 | zh |
| zh_male_dongfanghaoran_moon_bigtts | 东方浩然 | 男 | zh |
| zh_male_jieshuoxiaoming_moon_bigtts | 解说小明 | 男 | zh |
| zh_male_linjiananhai_moon_bigtts | 邻家男孩 | 男 | zh |
| zh_male_M100_conversation_wvae_bigtts | 悠悠君子 | 男 | zh |
| zh_male_qingyiyuxuan_mars_bigtts | 清逸语轩 | 男 | zh |
| zh_male_xudong_conversation_wvae_bigtts | 旭东 | 男 | zh |
| en_female_dacey_conversation_wvae_bigtts | Dacey | 女 | en |
| en_female_emily_mars_bigtts | Emily | 女 | en |
| en_female_lauren_moon_bigtts | Lauren | 女 | en |
| en_female_sarah_new_conversation_wvae_bigtts | Sarah | 女 | en |
| en_male_charlie_conversation_wvae_bigtts | Charlie | 男 | en |
| en_male_jason_conversation_wvae_bigtts | Jason | 男 | en |

- 少部分其它官方 ID（如 `multi_*_v3_uranus_bigtts`、`zh_female_cancan_*`、`zh_female_shuangkuaisisi_*`）会回退默认音色；传入未验证 ID 时服务端也会回退到默认，不报错。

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

App 允许最多 3 个音色按百分比混合，流程：试听预生成混合音色 → 保存/创建混合音色 → 之后的 TTS 用返回的 `style_id` 作为 `speaker`。相关接口均需登录 Cookie（`/alice/*` 在游客态返回 `710012001 登录已过期`）。

### 3.1 音色列表（需要 Cookie）

- `POST /alice/user_voice/recommend`
  Body：`{"page_index":1,"page_size":30,"recommend_type":10,"language_code":"zh","tab_key":"female","bot_name":"","bot_desc":"","voice_id":"","bot_id":"","bot_model_type":""}`
  返回 `ugc_voice_list`（每项含 `id`(voice_id)、`style_id`、`name`、`icon`、`preview.preview_audio/preview_text`、`tag_list`、`language_code` 等）。
- 其它：`POST /alice/user_voice/tab`（推荐/女声/男声/角色/口音 tab）、`POST /alice/user_voice/pgc_voice_list`、`POST /alice/user_voice/list`（我的复刻音色）。
- Tab 定义：`1=推荐(recommend_type 1)`、`2=female`、`3=male`、`4=characters`、`5=accent`（`recommend_type 10`）。
- 过滤掉 `style_id` 以 `BV` 开头的项。

### 3.2 试听混合音色

`POST /alice/audio/conf_preview_create`

```json
{
  "pitch_f64": 0,
  "speech_rate_f64": 1,
  "bot_language": "zh",
  "voice_list": [
    { "voice_id": "", "style_id": "zh_female_wenroutaozi_uranus_bigtts", "percentage": 60 },
    { "voice_id": "", "style_id": "zh_male_ahu_conversation_wvae_bigtts", "percentage": 40 }
  ]
}
```

- 字段名来自 App 序列化模型 `MixPreviewCreateRequest`（`pitch_f64`, `speech_rate_f64`, `bot_language`, `voice_list`）。
- `voice_list` 项为 `MixPreviewVoiceItemRequest`：`voice_id`（歌声/UGC 的 id，可为空）、`style_id`（官方音色 style_id）、`percentage`（整数百分比，总和 100）。
- 返回试听音频（`--preview` 会尝试从响应中提取 url/base64 并保存）。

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
- 之后 TTS 只需把 `tts.speaker` 设为返回的 `style_id`，并把 `SpeakerVoice.extra` 合入 `tts.extra`（App 行为；CLI 保存后在 `doubao.mix` 中记录）。

### 3.4 保存 / 查询

- `POST /alice/audio/conf_save_user_bot_voice`
  Body：`voice_id`, `bot_id`, `voice_list`, `pitch`, `speech_rate`, `pitch_f64`, `speech_rate_f64`, `bot_language`, `enter_method`, `preview_voice`
- `POST /alice/audio/conf_detail`：`{voice_id, bot_language, bot_id}`

### 3.5 登录 Cookie

在已登录的 `www.doubao.com` 获取 Cookie 请求头（至少包含 `sessionid`、`sid_guard`、`uid_tt`，可整串复制）：

```bash
aitts login doubao 'sessionid=...; sid_guard=...; uid_tt=...'
aitts mix zh_female_wenroutaozi_uranus_bigtts:60 zh_male_ahu_conversation_wvae_bigtts:40
aitts say "你好" --voice <上一步输出的 style_id>
```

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

`--format wav|pcm|opus`：输出 WAV（24kHz 单声道 s16le）、裸 PCM，或经 ffmpeg 转 opus/mp3/ogg。
