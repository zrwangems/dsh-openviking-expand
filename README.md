# OpenViking 扩展（DSH 插件）

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

本插件是 OpenViking（OV）的 DSH 扩展插件，把 OV 接入 DeepSeek Harness（OV 仓库：<https://github.com/volcengine/OpenViking>），提供两个可独立开关的组件：

- **console**：左侧栏 OpenViking Studio 控制台；
- **sidebar**：右侧栏「资源 + 技能」面板。

一个插件包，两个组件，各自有独立开关；壳层只负责装配，不提供功能。

## 组件

### console

左侧栏入口 + 中间列嵌入 OpenViking Studio。请求由宿主代理，浏览器端不保存 OpenViking 的 key。

### sidebar

右侧栏顶部一排四个入口，点哪个下面就换哪个的内容（不是四个独立页签）：

| 入口 | 数据源 |
| --- | --- |
| 私有资源 | `viking://~/resources` |
| 公共资源 | `viking://resources` |
| 私有技能 | `viking://~/skills` |
| 公共技能 | `viking://agent/skills` |

资源两块按文件树做：

- 面包屑 + 逐级展开，点文件夹是展开目录；
- 文件夹右侧的箭头看 L0 摘要 + L1 概览；文件点击直接打开，不带箭头；
- 文件夹和文件都能 `@` 到输入框，把 URI 作为引用带进当前会话。

技能两块只有列表（一行一个技能名，带搜索框），不展开包内文件：

- 点一条等于在输入框里敲 `/技能名`，走 DSH 自己的斜杠技能：消息里认成 skill 引用，宿主在这一步把那份 `SKILL.md` 注入上下文。不是 `@` 引用块，也不会提前把正文塞进会话；
- 这些技能同时注册成了 DSH 的 skill 提供方，所以 `/` 菜单里能直接选，模型也按名字用 `skill` 工具按需加载；目录里默认排在同名本地技能之后（`100`–`500` 是标准目录，`600` 是随包技能，OV 是 `550`），本地装了同名技能就以本地那份为准；
- `↗` 打开 `SKILL.md`（走条目页签）；
- 模型需要包里的脚本或引用文件时，按技能 URI 自己取，插件不整包下载；
- 列表会拉完私有根和共享根下的全部技能，一次显示 200 条、可以继续加载，`200` 不是总数上限；名字以 `.` 开头的目录（如 `.skillHistory`）和没有 `SKILL.md` 的目录不会出现；
- DSH 的技能名只收 kebab-case：OV 里本来就合规的名字原样用，中文、下划线、大写这类会折成命令名（右侧灰字标出来），两个根里重名的第二条会带 `-2`。

技能的注册挂在 sidebar 组件上（`ctx.skills.registerProvider`）：只开控制台时，`/` 菜单里不会出现 OV 技能。模型看到的是「名字 + 描述」目录，和本地技能一样，正文只在真要加载时才读；OV 技能多的时候这段目录也会跟着变长。

右侧栏依赖 [dsh-better-sidebar](https://github.com/omdsh-dev/DSH-better-sidebar)；未安装时 console 仍可正常使用。

## 环境要求

- DSH Web 或 Desktop，`0.3.0-rc.1` 至 `<0.4.0`；
- OpenViking `0.5.x`，`/health` 可访问；
- 可选：`dsh-better-sidebar` `0.35.x`，用于右侧栏页签。

## 安装

在 DSH 插件管理器中搜索并安装：

```text
dsh-openviking-expand
```

也可以使用命令行：

```bash
dsh plugin --profile web add dsh-openviking-expand
```

从源码开发：

```bash
git clone <this-repository-url>
cd dsh-openviking-expand
node scripts/build-client.mjs
dsh plugin --profile web add .
```

安装后在插件列表确认「OpenViking 扩展」已启用，硬刷新浏览器。

## 配置

不需要在 DSH 插件设置页填写 OV 连接。插件启动时自动读取本机配置：

1. `OPENVIKING_URL` / `OPENVIKING_BASE_URL`、`OPENVIKING_API_KEY` 等环境变量；
2. `~/.openviking/ovcli.conf`（`url`、`api_key`、`root_api_key`、`account`、`user`）；
3. `~/.openviking/ov.conf`（`server.url`，或 `server.host` + `server.port`，以及 `server.root_api_key`）；
4. 旧版插件保存的连接（仅作兼容兜底）；
5. 默认地址 `http://127.0.0.1:1933`。

也可以用 `OPENVIKING_CLI_CONFIG_FILE` 和 `OPENVIKING_CONFIG_FILE` 指定两个配置文件的路径。修改配置后重启 DSH 生效。日常推荐使用 `ov` CLI 配置好连接后直接打开插件。

嵌入的 Studio 仍支持自行添加和切换连接，但控制台与侧边栏读取哪台 OpenViking 只由上面的本机配置决定：浏览器半侧不再跟随 Studio 里选中的连接，也不会把地址或密钥带进插件请求。插件创建的 `dsh-console` 连接会在每次加载时同步到本机配置的地址和密钥（包括从旧的 `127.0.0.1` 迁移到新地址）；用户自己创建的 Studio 连接保留在列表里，不会被删除或修改。

## 使用

### 控制台与侧边栏

- 左侧栏 OpenViking：打开 Studio；
- 右侧栏 `+`：选择 OpenViking，在私有/公共资源与私有/公共技能之间切换；
- 资源行内 `@`：把 URI 引用到当前会话；文件夹的箭头：看 L0/L1；
- 技能行点击：插入 `/技能名`，等于用 DSH 原生斜杠技能调它，宿主注入 `SKILL.md`；`↗` 打开 `SKILL.md`。

## 架构

```text
DSH 浏览器
   │
   ├── /openviking-expand/*  ──► 插件 Host ──► OpenViking
   └── /studio/*             ──► OpenViking Studio 静态代理
```

相关文件：

- 插件壳与组件入口：`host/index.mjs`、`host/components/*`；
- 浏览器客户端：`client/`，构建为 `lib/client.js`；
- 本机 OV 配置读取：`host/config.mjs`；旧版 `~/.dsh/openviking-expand.json` 只读兼容，不再写入。

## 安全

- 本机 OV 配置只由 Host 读取，插件不再另存地址或密钥，也不会把本机凭据转发给 Studio 中选择的其他服务；
- `viking://` 只读；拒绝 `..`、控制字符、查询串和反斜杠；
- 技能行只写一个 `/技能名`，不安装、不落盘、不执行技能包里的脚本；技能正文只在 DSH 加载该技能时从 OpenViking 读一次；
- 插件不安装、不修改、不删除任何外部服务或容器。

## 开发

```bash
npm run check      # 构建客户端并做语法检查
npm test           # 单元测试
npm run smoke      # 客户端冒烟测试
```

发布前建议执行：

```bash
npm run check && npm test
npm pack --dry-run
```

## 许可证

AGPL-3.0-only，见 [LICENSE](LICENSE)。
