# ai-tts

**ai-tts** 是一个零运行时依赖的语音合成 CLI，统一调用豆包与 DeepSeek 的 TTS 能力，支持音色查询、试听、长文本合成和豆包原生音色混合。

## 安装

需要 Node.js ≥ 22。可选安装 ffmpeg，用于非 WAV/PCM 格式转换。

```bash
npm install -g https://github.com/Timeree/ai-tts.git
```

## 常用命令

```bash
aitts say -p doubao "你好，这是语音测试。" -o hello.wav
aitts say -p doubao -f article.txt --split 400 -o article.mp3
aitts voices doubao 撩人御姐
aitts demo doubao ICL_e6bae51d37fe --play
aitts doctor --offline
```

豆包文本合成无需登录。豆包目录内置 372 个实测音色，长文本自动分段。

### 豆包混音

混音需要登录 Cookie，从标准输入保存，避免将凭证写进命令历史：

```bash
aitts login doubao
aitts mix 撩人御姐:3 魅力苏菲:2 --preview -o preview.mp3
aitts mix 撩人御姐:3 魅力苏菲:2
aitts say -p doubao "试听混合音色" -o mix.wav
```

DeepSeek App 使用 `aitts login deepseek-app` 保存 userToken；DeepSeek API 使用 `DEEPSEEK_API_KEY` 或 `aitts login deepseek-api`。完整参数与配置见 `aitts --help`。

## 免责声明

本项目为独立社区工具，与豆包、DeepSeek 或相关服务提供方无隶属、授权或背书关系。接口、音色与可用性由第三方控制，可能变化或停止；使用前请自行确认适用的服务条款、费用、内容权利与隐私要求，并妥善保管 Cookie、Token 和 API Key。

协议与实现说明：[`docs/`](docs/)
