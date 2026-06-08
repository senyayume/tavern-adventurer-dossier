# 冒险档案 Adventurer Dossier

为 SillyTavern / TauriTavern 设计的游戏化活跃记录脚本。

它把活跃时长整理成一个角色档案面板：角色、时光星图、勋章、行囊、主题、衣装柜和同行伙伴都在同一个冒险档案里。

---

## 功能

- 魔棒入口：点击魔棒里的「冒险档案」打开面板
- 角色档案：等级、称号、XP、今日/本周/本月状态、同行伙伴
- 时光星图：热力图、实际总时长、活跃天数、日均时长、7/30 天趋势、月度轨迹、高光日
- 勋章册：称号收藏、成就图鉴、收藏进度
- 行囊：主题外观、任务板、衣装柜、伙伴图鉴
- RPG 经验与实际时长分离：实际时长只来自活跃记录，XP 可叠加展示外观加成
- 衣装柜分栏：武器、披风、徽记、饰品，方便后续扩展新外观
- 本地 localStorage 与 Tavern 扩展设置双写备份
- 支持酒馆助手 JSON 导入

---

## 安装方式

### 方式一：SillyTavern 原生扩展

1. 打开 SillyTavern → Extensions → Manage
2. 点击 Install from Git
3. 粘贴仓库地址：
   ```text
   https://github.com/senyayume/tavern-adventurer-dossier
   ```
4. 安装后重启 SillyTavern

### 方式二：酒馆助手插件

下载并导入：

```text
酒馆助手脚本-冒险档案-v2.0.0.json
```

---

## 使用说明

| 操作 | 方法 |
|------|------|
| 打开冒险档案 | 点击魔棒按钮里的「冒险档案」 |
| 查看时光星图 | 面板内进入「星图」 |
| 查看称号/成就 | 面板内进入「勋章」后点击对应卡片 |
| 查看主题/任务/衣装/伙伴 | 面板内进入「行囊」 |
| 更换主题 | 行囊 → 主题外观 |
| 装备外观 | 行囊 → 衣装柜 → 装备 |
| 设置同行伙伴 | 行囊 → 伙伴图鉴 → 同行 |

---

## 数据位置

| 数据 | 存储键 |
|------|--------|
| 活跃时长 | `st_usage_tracker_local` |
| 冒险档案元数据 | `st_usage_tracker_meta` |

数据不会主动上传到第三方服务。Chart.js 仅用于图表显示。

---

## 项目结构

```text
tavern-adventurer-dossier/
├── manifest.json
├── adventurer-dossier.user.js
├── 酒馆助手脚本-冒险档案-v2.0.0.json
├── CHANGELOG.md
├── README.md
└── .gitignore
```
