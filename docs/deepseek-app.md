# DeepSeek App 朗读 TTS 协议（逆向文档）

> 适用：DeepSeek App（Android v2.5.x）与网页 `chat.deepseek.com` 共用同一套 TTS 接口。
> 调研日期：2026-12-28。结论：四个音色接口仍在，服务端对普通登录账号放行；灰度只体现在前端 `tts_feature` 开关。

## 1. 鉴权

- `Authorization: Bearer <userToken>`
- `userToken`：登录网页后在 `localStorage.userToken` 的 `{"value":"<64位不透明串>"}`；不是 JWT。
- 推荐附加头：
  - `Content-Type: application/json`
  - `x-client-platform: web`
  - `x-client-version: 2.10.2`
  - `x-client-locale: zh_CN`
  - `x-device-id: <uuid>`（每个客户端持久化即可）
  - `Origin/Referer: https://chat.deepseek.com`
- 未带 token：`{"code":40002,"msg":"Missing Token"}`。

## 2. 音色

### 列表

`GET /api/v0/chat/tts/voices`

返回 `data.biz_data`：

```json
{
  "voices": [{
    "voice_id": "mira",
    "name_i18n": { "zh": "贝壳", "en": "..." },
    "description_i18n": { "zh": "百变活泼", "en": "..." },
    "gender": "female",
    "languages": ["zh", "yue", "en", "..."],
    "demo_urls": { "zh": "https://cdn.deepseek.com/chat/tts/voice-demos/mira_zh.<hash>.mp3" },
    "color_palette": {},
    "is_default": true
  }],
  "default_voice_id": "mira",
  "current_voice_id": "mira"
}
```

### 四个免费音色（实测/源码对照）

| voice_id | 中文名 | 性别 | 描述 | 语言数 |
| --- | --- | --- | --- | --- |
| `mira` | 贝壳 | 女 | 百变活泼 | 29（默认） |
| `echo` | 白浪 | 男 | 明朗坚定 | 29 |
| `stella` | 海星 | 女 | 俏皮甜美 | 10：`ar,en,id,ja,ko,ms,th,vi,yue,zh` |
| `tide` | 暗潮 | 男 | 低沉浑厚 | 10：同上 |

试听 CDN 无需登录即可下载：
`https://cdn.deepseek.com/chat/tts/voice-demos/mira_zh.79e34098.mp3`
（其它音色/语言的 `<hash>` 以 `demo_urls` 返回值为准）。

### 切换音色

`POST /api/v0/chat/tts/voice`  
Body：`{"voice_id":"mira" | "echo" | "stella" | "tide"}`  
返回 `data.biz_data.biz_code`：`0` 成功，`1` 音色下线，`2` 参数错误。  
切换是账号级状态，之后的 WS 合成都使用该 `current_voice_id`。

## 3. 合成流程

### 3.1 取一次性 ticket

`POST /api/v0/auth/ticket`  
Body：`{"scope":"tts"}`

```json
{"code":0,"data":{"biz_code":0,"biz_msg":"","biz_data":{"ticket":"<uuid>","expires_in_secs":600}}}
```

- ticket **一次性**：成功使用一次后立即失效（同票复用会直接 1006 断开/零帧）。
- 有效期 600 秒；每次新建 WS 前都重新取票。
- 服务端可能返回 `biz_code`: `9` NOT_AVAILABLE / `11` FORBIDDEN（账号限制/地区）。

### 3.2 WebSocket 合成

```
wss://chat.deepseek.com/api/v0/chat/tts/
  ?chat_session_id=<session_id>
  &message_id=<message_id>
  &ticket=<ticket>
  &mode=manual
  &format=pcm|opus
```

- 正文由服务端从该 `message_id` 的消息里读取，请求里**没有 text 字段**。
- `mode` 网页/App 朗读固定 `manual`；不是全双工语音通话的 `call/*` 协议。
- `format=pcm`：24 kHz、单声道、s16le 裸 PCM（推荐；CLI 自动包 WAV）。
- 原始 WebSocket 也支持裸 Opus packet 流（无 Ogg 容器）。CLI 统一请求 PCM；`--format opus` 通过 ffmpeg 转成标准 Ogg Opus 文件。
- 断线续传：再补 `audio_id`、`received_seq`、`played_seq` 查询参数（新的 ticket 仍需重新取）。

#### 帧格式

- 服务端**文本帧**：
  - `{"event":"ready","audio_id":"<uuid>","format":"pcm","voice_id":"mira","trace_id":"..."}`
  - `{"event":"finish","code":0,"msg":"success"}`（合成完成）
- 服务端**二进制帧**：前 4 字节为**大端 uint32 seq**，其后为负载（PCM 片段或 Opus packet）。
- 客户端**文本帧**：
  - `{"event":"ack","received_seq":n,"played_seq":n}`（每收一帧回一次，避免服务端流控）
  - `{"event":"abort","reason":"..."}`
  - `{"event":"finish"}`

### 3.3 错误码

| code | 名称 | 含义/提示 |
| --- | --- | --- |
| 0 | SUCCESS | 成功 |
| 1 | INTERNAL_ERROR | 服务内部错误 |
| 2 | INVALID_INPUT | 参数错误 |
| 3 | SERVICE_ERROR | 服务失败 |
| 4 | QUOTA_EXCEEDED | 今日朗读限额用完 |
| 5 | RATE_LIMIT_REACHED | 操作过于频繁 |
| 6 | NO_CONTENT | 消息无可读内容 |
| 7 | UNSUPPORTED_LANGUAGE | 当前语言不支持 |
| 8 | VOICE_UNSUPPORTED_LANGUAGE | 该音色不支持当前语言 |
| 9 | NOT_AVAILABLE | TTS 未对账号放行 |
| 10 | RESUME_EXPIRED | 续传过期 |
| 11 | FORBIDDEN | 禁止访问 |
| 12 | CONTENT_FILTER | 内容审核拒绝 |

## 4. 灰度开关（为什么「没被灰度也能用」）

- 前端是否显示朗读按钮只读远程配置缓存：
  `localStorage["__ds_remote_feature_store_model"].entries.model_configs.value[].tts_feature`
- 判断等价于 `models.some(m => !!m.tts_feature)`；Android 端对应 `ModelConfig.tts_feature` 非空。
- 把最后一个模型配置补成 `tts_feature: {}` 并把 `remoteVersion` 抬高，即可强行显示入口；服务端接口本身不校验灰度。
- 注意：网页端只会朗读**会话中已有的消息**；要在 CLI 里读任意文本需先造会话/消息（见第 5 节）。

## 5. 任意文本方案（CLI `say`）

由于合成接口只带 session/message id，CLI 用聊天接口临时造一条消息：

1. `POST /api/v0/chat_session/create`（body `{}`）→ `data.biz_data.chat_session.id`
2. `POST /api/v0/chat/create_pow_challenge`（body `{"target_path":"/api/v0/chat/completion"}`）
   → `challenge = {algorithm:"DeepSeekHashV1", challenge, salt, signature, difficulty, expire_at, expire_after}`
3. 解 PoW：求最小 `i < difficulty`，使 `sha3_256(salt + "_" + signature + "_" + i) == challenge`（CLI `src/pow.mjs`）
4. 请求头加：
   `X-DS-PoW-Response: base64(JSON.stringify({algorithm,challenge,salt,answer,signature,target_path}))`
5. `POST /api/v0/chat/completion`（SSE），body 关键字段：
   ```json
   {
     "chat_session_id": "<id>",
     "parent_message_id": null,
     "model_type": "default",
     "prompt": "<要朗读的文本>",
     "ref_file_ids": [],
     "thinking_enabled": false,
     "search_enabled": false
   }
   ```
   SSE `event: ready` 的 data 同时带 `request_message_id`（用户消息）与 `response_message_id`（助手消息）：
   ```
   event: ready
   data: {"request_message_id":123,"response_message_id":124,"model_type":"default"}
   ```
6. 用 `request_message_id`（或失败时 `response_message_id`）调用第 3 节 WS 合成。  
   若只需朗读已有对话，直接跳过第 1–5 步，用 `aitts read -s <session> -m <message>`。

## 6. 会话历史（辅助）

`GET /api/v0/chat/history_messages?chat_session_id=<id>`  
返回 `data.biz_data.chat_messages[]`，每项含 `message_id`、`role`、`content` 等；CLI `aitts last -s <id>` 取最后一条有正文的消息。

## 7. 其它端点（App 同源，当前不需要）

- `GET /api/v0/users/current`
- `GET /api/v0/ip_to_country_code`（返回出口 IP/国家码，决定注册方式：CN 手机号 / 非 CN 邮箱）
- `POST /api/v0/users/create_email_verification_code`（非 CN 注册用 hCaptcha；需 `scenario:"register"`）
- `POST /api/v0/users/register`（邮箱注册，body 含 `locale/region/payload{email,email_verification_code,password}/device_id/os`）
- `POST /api/v0/users/login`（账号密码登录）
- `POST /api/v0/users/login_by_mobile_sms`（手机验证码登录）
- `POST /api/v0/call/*`（实时语音通话，另一套协议）

## 8. 调研结论与边界

- 线上 APK（2.5.x）反编译与网页最新 bundle（`main.a02f305a95.js` + `web-tts.bc23f69120.js`）均仍包含上述 3 个 TTS HTTP 端点与同一 WS 路径。
- 公开 CDN 试听文件实测可下载（`mira_zh...mp3` 200，64kbps 24kHz mono）。
- 未登录调用 voices 返回 `40002 INVALID_TOKEN`，说明需要普通登录账号；注册路径的 hCaptcha 未纳入协议必需项。
- 灰度只关前端入口，不关接口；但服务端仍可能对受限账号返回 `biz_code 9/11`。
- 语种不匹配错误：海星/暗潮只有 10 语种，贝壳/白浪 29 语种。
