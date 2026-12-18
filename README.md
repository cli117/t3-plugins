# t3-plugins

基于 T3 Code 桌面端官方 **「查看 → 使用自定义前端…」（Custom Frontend）** 能力实现的个人前端插件集。

- **不 fork T3 Code、不拆改 `T3 Code (Beta).app`**，官方代码签名与自动更新完整保留。
- 所有插件共享一个悬浮条与统一设置面板（Shadow DOM 样式隔离，可拖动、自适应深浅色），每个插件支持独立开关与配置项（持久化在 `localStorage`，支持导出/导入）。
- 随时可在 T3 菜单点击「恢复自带前端」一键回退。

## 内置插件

1. **实时 TPS 监控（`tps-meter`）**
   - 通过 T3 统一的 WebSocket 事件计算输出速度，同时支持 **Antigravity、Codex** 等所有接入 T3 的模型（包括直连远程环境）。
   - 未进入连续吐字前明确展示当前阶段（`等待中` / `思考中` / `工具中` + `TTFT`），不再混淆暂显上一轮速度；流式吐字中估算 `~tok/s`，回合结束按精确 `outputTokens` 自动校准。
   - **可选本机 Antigravity 子步思考统计**（`helper.mjs`，默认随 `--install` 安装）：只读解析本机 `antigravity-acp/conversations/<id>.db` 的 `gen_metadata` 数值字段（`output/thinking/response` Token、`timeToFirstToken`、`streamingDuration`），在思考与调工具阶段按每个子调用实时刷新 TPS；未安装或查看远程环境时自动静默回退到纯前端模式。
   - 点击浮条查看流式速度、含首字速度、最近一步速度（原生子步模式下）、TTFT、流式/工具耗时、输出/思考/输入 Token、缓存命中（最新一步/本轮命中率、缓存复用、未缓存新增与当前会话加权平均）、上下文占比及最近 10 次回合。
   - 支持配置速度统计方式（纯生成速度 / 综合速度）、浮条展示项（TTFT 与最新一步缓存命中率默认开启，缓存骤降时变色提醒；上下文占比默认关闭）与本机 Antigravity 思考期速度开关。
2. **Settled 批量归档（`settled-cleaner`，默认关闭）**
   - 入口位于设置弹窗的「Settled 批量归档」卡片内（不占用悬浮条空间）。
   - 按「超期天数」「标题关键词」「极短条目数」筛选 Settled 会话，支持点击「加载更早」分页拉取历史 Settled；连接多个环境时自动显示所属环境标签并提供按环境筛选。
   - 自动跳过当前会话、运行中、后台任务、等待确认，以及（可开关）置顶与存在未关闭 PR 的会话。
   - 仅执行可逆的 `archive` 归档操作（带二次确认），归档后可在 T3「设置 → 已归档会话」随时恢复。
3. **禁用单波浪删除线（`markdown-tilde-fix`，默认开启）**
   - 修复 T3 助手回复中成对单波浪号（如数值区间 `6万~8万`、`500~1000`）被内置 WASM Markdown 引擎误渲染为删除线的问题，同时保留标准双波浪删除线（`~~删除线~~`）。
   - 通过 `ext/core/markdown-hook.js` 在模块加载前拦截 Markdown WASM 实例并置位其内置的 `singleTilde: false` 标志位，不修改 `app.asar` 或混淆 JS，随 T3 自动升级持续生效。

## 快速使用（macOS）

```bash
# 一键安装：同步官方前端、安装自动同步监听、安装并启动本机伴生服务（含 Antigravity 子步统计与应用内更新）
node sync.mjs --install
```

如仅需纯前端模式（不安装任何常驻后台进程），可加 `--no-helper`：

```bash
node sync.mjs --install --no-helper
```

然后在 T3 Code 桌面端顶部菜单选择：
**查看 → 使用自定义前端…**（`View → Use Custom Frontend…`），填入目录：
`~/.t3/custom-frontend`（需填写绝对路径，如 `/Users/<你的用户名>/.t3/custom-frontend`）。

之后无需在重启电脑或 T3 更新后手动重跑脚本（`launchd` 会自动开机自启并在 T3 更新或 `ext/`、`helper.mjs` 改动时自动同步）。常用命令：

```bash
node sync.mjs --status            # 查看当前版本、同步状态、监听与本机小服务状态
node sync.mjs --force             # 强制重新同步全部前端资源
node sync.mjs --uninstall         # 移除全部 macOS LaunchAgent 并清理本机小服务配置
node sync.mjs --enable            # 写入 desktop-settings.json（重启 T3 生效）
node sync.mjs --disable           # 清除 desktop-settings.json 中的自定义前端
```

快捷键：`Alt + Shift + P`（或点击悬浮条右侧 `⚙`）打开插件设置面板。

## 为什么更新后需要同步？

T3 的「使用自定义前端」目录模式是从 `~/.t3/custom-frontend` 读取网页文件，而不是直接读取 `app.asar`。运行 `--install` 后，macOS `launchd` 会注册两个后台任务：

- `com.cli117.t3-plugins-sync`：按事件监听 `T3 Code (Beta).app/Contents/Info.plist`、`ext/` 与 `helper.mjs`，有变动时自动增量同步并更新 `index.html` 触发 T3 热重载（平时不常驻内存）。
- `com.cli117.t3-plugins-helper`（`--no-helper` 可跳过）：复制到 `~/.t3/t3-plugins/helper.mjs` 并开机常驻，默认仅绑定 `127.0.0.1:43773`，强制校验 `Origin`（仅允许 `t3code://app` / `t3code-dev://app` / `localhost` / `127.0.0.1`）与安装时生成的随机 token（权限 `0600` 存于 `~/.t3/t3-plugins/helper.json`）。提供两项能力：
  1. 只读打开本机 Antigravity SQLite，仅返回 token 数量与耗时数字（绝不返回对话原文）；未安装或访问远程环境时前端自动静默回退到纯前端模式。
  2. 插件集应用内更新（跟踪写死的 `cli117/t3-plugins` `main` 分支，**自动检查默认关闭**，可在设置「总览与通用」手动点击「检查更新」；开启自动检查后，发现新版本会在右上角浮条显示 `↑ 更新` 按钮）。从本地 git 仓库安装时走 `git pull --ff-only`（有未提交改动或未推送提交时拒绝覆盖）；脱离 git 仓库时下载锁定 40 位 SHA 的 tarball 到临时目录，校验路径/无软链与 `node --check` 通过后原子替换 `~/.t3/t3-plugins/src/`（保留 `.prev` 备份并支持失败回滚），更新完由 T3 自动热重载。

## 目录结构

```text
t3-plugins/
├── sync.mjs                   # 增量同步脚本、一键安装与 launchd 管理
├── helper.mjs                 # 可选本机伴生服务（Antigravity 子步指标 + 应用内更新，默认仅监听 127.0.0.1）
├── ext/
│   ├── core/
│   │   ├── ws-hook.js         # 拦截并复用 T3 RPC WebSocket（零侵入透传）
│   │   ├── markdown-hook.js   # 拦截 Markdown WASM 引擎禁用单波浪删除线
│   │   ├── compact.js         # compactShell / idTable 解码
│   │   ├── config.js          # localStorage 配置持久化与导入导出
│   │   ├── store.js           # 会话 / 项目 / 路由状态与 RPC 封装
│   │   ├── settings-panel.js  # Shadow DOM 悬浮条与统一设置面板
│   │   └── loader.js          # 插件注册与生命周期管理
│   └── plugins/
│       ├── tps-core.js        # TPS 计时与 Token 估算/校准逻辑
│       ├── tps-meter.js       # 实时 TPS 浮条与详情弹窗
│       ├── settled-core.js    # Settled 筛选与保护规则
│       ├── settled-cleaner.js # Settled 批量归档面板
│       └── markdown-tilde-fix.js # 禁用单波浪删除线开关插件
└── test/
    └── core.test.mjs          # 核心逻辑单元测试
```

## 新增插件

在 `ext/plugins/` 新建一个模块，导出如下结构并在 `ext/core/loader.js` 的 `BUILTIN_PLUGINS` 中注册即可自动出现在设置面板：

```js
export const myPlugin = {
  id: 'my-plugin',
  name: '我的插件',
  description: '插件说明',
  // category: '效率', // 可选：左侧导航分组
  // order: 50,       // 可选：排序权重（默认 100）
  // icon: '<svg .../>', // 可选：14x14 内联 SVG
  defaultEnabled: true,
  settingsSchema: [
    { key: 'flag', label: '某开关', type: 'boolean', default: true },
  ],
  mount({ store, ui, getSettings }) {
    const btn = document.createElement('button');
    btn.className = 'pill-btn';
    btn.textContent = '示例';
    ui.setDockSlot('my-plugin', btn);
    return {
      onSettingsChange(next) {},
      unmount() { ui.setDockSlot('my-plugin', null); },
    };
  },
};
```
