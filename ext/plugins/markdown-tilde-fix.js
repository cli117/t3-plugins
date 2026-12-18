export const markdownTildeFixPlugin = {
  id: 'markdown-tilde-fix',
  name: '禁用单波浪删除线',
  description:
    '修复助手回复中成对单波浪号（如 6万~8万、500~1000）被误渲染为删除线的问题，同时保留标准双波浪删除线（~~删除线~~）。切换后对新渲染生效，已渲染消息刷新页面生效。',
  defaultEnabled: true,
  settingsSchema: [],

  mount() {
    globalThis.__T3_EXT_MD__?.setEnabled(true);
    return {
      unmount() {
        globalThis.__T3_EXT_MD__?.setEnabled(false);
      },
    };
  },
};
