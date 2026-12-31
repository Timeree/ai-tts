# ai-tts

**ai-tts** 是一个零运行时依赖的语音合成 CLI，统一调用豆包与 DeepSeek 的 TTS 能力，支持音色查询、试听、长文本合成和豆包原生音色混合。

## 安装

需要 Node.js ≥ 22。可选安装 ffmpeg，用于非 WAV/PCM 格式转换。

```bash
npm install -g https://codeload.github.com/Timeree/ai-tts/tar.gz/refs/heads/master
```

更新用 `aitts update`，仅检查用 `aitts update --check`。旧版全局安装若提示不是 Git 源码检出，先重跑上面的安装命令一次。

## 常用命令

```bash
aitts say -p doubao "你好" | mpv -                       # 交互选音色，边合成边播放
aitts say -p doubao -v 撩人御姐 "你好" | mpv -           # 名称或 style_id
aitts say -p doubao -f article.txt -o article.wav        # 保存文件，长文本自动分段
aitts voices doubao 撩人御姐
```

豆包文本合成无需登录；内置 372 个实测音色。DeepSeek App 使用 `aitts login deepseek-app` 保存 userToken。完整选项见 `aitts --help`。

### 豆包混音

混音需要登录 Cookie，从标准输入保存，避免将凭证写进命令历史：

```bash
aitts login doubao
aitts mix 撩人御姐:3 魅力苏菲:2 --preview -o preview.mp3
aitts mix 撩人御姐:3 魅力苏菲:2
aitts say -p doubao "试听混合音色" -o mix.wav
```

豆包在云端按权重创建组合音色，返回 `style_id` 供后续合成使用。服务端未公开具体的声学融合算法。详见[豆包协议](docs/doubao.md)。

## 免责声明

本项目为独立社区工具，与豆包、DeepSeek 或相关服务提供方无隶属、授权或背书关系。接口、音色与可用性由第三方控制，可能变化或停止；使用前请自行确认适用的服务条款、费用、内容权利与隐私要求，并妥善保管 Cookie 和 Token。

协议与实现说明：[`docs/`](docs/)
