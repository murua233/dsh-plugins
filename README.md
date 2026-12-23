# dsh-plugins

我的 DSH（DeepSeek Harness）插件索引仓库。本仓库根目录的 `index.json` 是 DSH「插件 → 发现（Discover）」标签页可添加的**插件索引源**（format 1）。

## 插件清单

| 目录 | 插件 | 说明 |
|---|---|---|
| `deepseek-balance/` | @local/deepseek-balance v1.2.0 | DeepSeek 账号余额、今日已用、峰谷时段；每条云端回复内联该轮扣费与缓存拆分弹窗 |

## 使用者（朋友）怎么装

1. 打开 DSH → **Plugins（插件）** 页 → **发现（Discover）** 标签页（若无此标签页：实验性插件里打开「自定义插件索引」）。
2. **添加索引源** → 填本仓库地址：`https://github.com/murua233/dsh-plugins`（DSH 会读默认分支根目录的 index.json）。
3. 在发现页搜索插件 → 点 **安装** → 确认框里核对来源（Git 仓库 + commit + 目录）→ 装完新开一个会话生效。

前提：本机 DSH ≥ 0.3.0-rc.3；deepseek-balance 需要已登录 DeepSeek 账号（读自己的余额/用量）。

## 维护者更新流程（网页路线，无需 git）

1. 本地改好插件源码后，把新文件覆盖上传到本仓库对应目录（网页拖拽上传或网页编辑器修改），DSH 会生成新 commit。
2. 打开新 commit 页面，复制 40 位 SHA。
3. 网页编辑根目录 `index.json`：在该插件 `versions` 数组开头新增一条（version 递增、publishTimestamp 填当前 Unix 秒、source.commit 填第 2 步的 SHA），保存生成新 commit。
4. 所有添加过本索引的用户会看到「有新版本」提示。

## 占位符说明（上传前必做）

全局替换 `murua233` 为你的 GitHub 用户名（出现在 index.json、package.json、本 README）。
`index.json` 里的 `REPLACE_AFTER_UPLOAD` 在首次上传完成后，按上面更新流程第 2-3 步填真实 commit SHA。
