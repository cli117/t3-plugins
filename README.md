# t3-plugins

基于 T3 Code 桌面端官方 **「视图 → 使用自定义前端…」（Custom Frontend）** 能力实现的个人前端插件集。

- **不 fork T3 Code、不拆改 `T3 Code (Beta).app`**，官方代码签名与自动更新完整保留。
- 所有插件共享一个悬浮条与统一设置面板（Shadow DOM 样式隔离，可拖动、自适应深浅色），每个插件支持独立开关与配置项（持久化在 `localStorage`，支持导出/导入）。
- 随时可在 T3 菜单点击「恢复自带前端」一键回退。

## 内置插件

1. **实时 TPS 监控（`tps-meter`）**
   - 通过 T3 统一的 WebSocket 事件计算输出速度，同时支持 **Antigravity、Codex** 等所有接入 T3 的模型。
   - 生成中按流式增量估算 `~tok/s`（自动暂停并剔除工具调用/等待审批耗时），回合结束收到精确 `outputTokens` 后自动校准为精确 `tok/s`。
   - 点击胶囊查看流式速度、含首字速度、TTFT、活跃流式耗时、输出/思考/输入/缓存 Token、缓存命中率、上下文占比及最近 10 次回合。
   - 支持配置计算口径（仅活跃流式 / 含首字）、胶囊展示项及流式停顿分段阈值。
2. **Settled 批量归档（`settled-cleaner`）**
   - 按「超期天数」「标题关键词」「极短条目数」筛选 Settled 会话，支持点击「加载更早」分页拉取历史 Settled。
   - 自动跳过当前会话、运行中、后台任务、等待确认，以及（可开关）置顶与存在未关闭 PR 的会话。
   - 仅执行可逆的 `archive` 归档操作（带二次确认），归档后可在 T3「设置 → 已归档会话」随时恢复。

## 快速使用（macOS）

```bash
# 1. 首次同步官方前端到 ~/.t3/custom-frontend 并注入插件入口
node sync.mjs

# 2. 安装后台自动同步（监听 T3 更新与本仓库 ext/ 目录改动，自动热重载）
node sync.mjs --install-watcher
```

然后在 T3 Code 桌面端顶部菜单选择：
**视图 → 使用自定义前端…**（`View → Use Custom Frontend…`），填入目录：
`~/.t3/custom-frontend`（需填写绝对路径，如 `/Users/<你的用户名>/.t3/custom-frontend`）。

之后也可以用命令查看状态或切换配置：

```bash
node sync.mjs --status            # 查看当前版本、同步状态与后台监听状态
node sync.mjs --force             # 强制重新同步全部前端资源
node sync.mjs --uninstall-watcher # 移除 macOS 后台自动同步
node sync.mjs --enable            # 写入 desktop-settings.json（重启 T3 生效）
node sync.mjs --disable           # 清除 desktop-settings.json 中的自定义前端
```

快捷键：`Alt + Shift + P`（或点击悬浮条右侧 `⚙`）打开插件设置面板。

## 为什么更新后需要同步？

T3 的「使用自定义前端」目录模式是从 `~/.t3/custom-frontend` 读取网页文件，而不是直接读取 `app.asar`。安装 `--install-watcher` 后，macOS `launchd` 会监听 `T3 Code (Beta).app/Contents/Info.plist` 与 `ext/` 目录；T3 更新或你修改插件代码后，脚本会自动增量同步（复用未变更的静态资源）并最后更新 `index.html`，T3 桌面端会自动检测到变化并刷新。

## 目录结构

```text
t3-plugins/
├── sync.mjs                   # 增量同步脚本与 launchd 监听管理
├── ext/
│   ├── core/
│   │   ├── ws-hook.js         # 拦截并复用 T3 RPC WebSocket（零侵入透传）
│   │   ├── compact.js         # compactShell / idTable 解码
│   │   ├── config.js          # localStorage 配置持久化与导入导出
│   │   ├── store.js           # 会话 / 项目 / 路由状态与 RPC 封装
│   │   ├── settings-panel.js  # Shadow DOM 悬浮条与统一设置面板
│   │   └── loader.js          # 插件注册与生命周期管理
│   └── plugins/
│       ├── tps-core.js        # TPS 计时与 Token 估算/校准逻辑
│       ├── tps-meter.js       # 实时 TPS 胶囊与详情弹窗
│       ├── settled-core.js    # Settled 筛选与保护规则
│       └── settled-cleaner.js # Settled 批量归档面板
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
