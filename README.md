# 原神关系网 CLI

在终端查询 CatForest 原神关系网的非官方客户端。命令默认输出中文，可切换数据语言。使用 `--json` 可以把结果传给脚本。

## 安装

需要 Node.js 20 或更高版本。安装包无第三方 npm 依赖。下载 `.tgz` 后，在文件所在目录运行下方命令。[GitHub Releases](https://github.com/asukaji/genshin-ties-cli/releases)

```sh
npm install -g ./genshin-ties-cli-1.0.0.tgz
genshin-ties --help
```

也可以从源码安装。

```sh
git clone https://github.com/asukaji/genshin-ties-cli.git
cd genshin-ties-cli
npm install -g .
```

在源码目录中，`node cli.mjs --help` 可以直接运行。

## 查询

| 命令 | 用途 |
| --- | --- |
| `characters [角色名]` | 搜索角色，支持 `--region 璃月`、`--element 火` 和 `--playable`。 |
| `character <角色>` | 查看角色信息、语音和关系数量。 |
| `relations <角色>` | 查看关系网。`--mode` 可选 `all`、`voice`、`connection`、`defined`。 |
| `pair <角色A> <角色B>` | 查看两人的关系分级、语音、剧情证据、共同提及的角色和间接提及链。 |
| `voices <角色> [另一角色]` | 查询台词、语音编号、音频和出处。 |
| `play <语音编号或键>` | 播放一条语音。用 `play <角色A> <角色B> --dialog` 按双方交替播放。 |
| `quests [关键词]` | 搜索剧情出处。用 `--category` 筛选，如 `世界任务` 或 `world-quest`。 |
| `quest <任务 ID>` | 查看任务收录的对话证据，附原文出处。 |
| `story <角色>` | 阅读站点提供的角色故事全文。 |
| `mail <角色> [年份]` | 阅读生日邮件及有文字的随信插画，附网页和出处。 |
| `stats` | 查看收录数量和排行。`--rank` 可选 `in`、`out`、`connections`。 |
| `link [角色A [角色B]]` | 生成原站链接，可切换语音、交集和明确关系视图。 |
| `sources` | 查看站点信息源。 |

```sh
genshin-ties characters --region 璃月 --element 火
genshin-ties relations 可莉 --mode defined
genshin-ties relations 胡桃 --mode connection --limit 5
genshin-ties pair 胡桃 钟离 --limit 3
genshin-ties voices 温迪 钟离 --direction out --lang en --voice-lang ja --json
genshin-ties play 温迪 钟离 --dialog --voice-lang zh --volume 75
genshin-ties quests 海灯节 --limit 5
genshin-ties quest event-liyue-3-01
genshin-ties story 钟离 --all
genshin-ties mail 胡桃 2025 --lang en
genshin-ties link 胡桃 钟离
```

角色可以用中文名、当前语言的显示名、站点 ID 或已收录的别名查询。如使用英文 ID，含空格的名称需要引号，例如 `"Hu Tao"`，也可以输入 `Hu_Tao`。

## 参数

- `--lang zh|en|ja|ko` 切换角色名和查询结果的语言。缺少翻译时，部分内容会显示中文原文。
- `--voice-lang zh|en|ja|ko` 单独选择语音语言。JSON 中的 `audioLanguage` 标明实际语言。
- `--traveler lumine|aether` 切换旅行者荧或空。默认荧。
- `--direction out|in|both` 筛选第一位角色说出、被提及或双向的语音。查询角色对时也会筛选有明确方向的剧情提及。
- `--tier 1` 至 `--tier 6` 筛选没有交集、同场、同场交谈、同属组织、语音或故事提及、关系明确。
- `--limit N` 限制每组输出，`--all` 展开全部。普通详情查询默认每组 20 项。
- `--refresh` 重新获取在线数据，`--offline` 读取已有缓存。首次查询相应数据需要联网。可用 `GENSHIN_TIES_CACHE_DIR` 指定缓存目录。

播放需要联网。macOS 使用自带的 `afplay`，也支持使用 `ffplay` 或 `mpv`。`voices` 会返回语音链接，可交给其他播放器。语音数字编号对应当前站点数据版本，脚本可使用 `voices --json` 返回的 `key`。

## 数据和网页入口

数据来自 [CatForest 原神关系网](https://ties.catforest.dev/genshin) 的公开页面资源。CLI 查询时读取原站资源，安装包只包含程序和说明。站点资源格式变化时，客户端可能需要更新。

任务证据只覆盖关系网收录的条目。要看完整任务文本，打开 `quest` 输出的出处。关系图、分享卡片和站点反馈表单可通过 `link` 生成的网页链接打开。
