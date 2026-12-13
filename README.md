# 月梭 LunarLoom

**LUNAR AI Minecraft Mod Harness** · 包名/仓库 `lunar-rig` · 命令行 `lrig`（或 `lunar rig`）

把 [automods.cn](https://automods.cn)（说一句话、AI 帮你做 Minecraft 模组）整套搬到桌面：
**同一个工作流、同一套产物，但模型换成你自己的 API，全部在本机跑。**

```bash
lrig                 # 打开图形界面
lrig doctor          # 体检：Java / Gradle / 配置 / 数据目录
lunar rig paths      # 和 lrig paths 是同一个程序
```

- 不登录、不上传、不联网校验；数据只在你自己的磁盘上
- 模型可以是 DeepSeek / OpenAI / Claude / Gemini / 通义 / Kimi / 中转站 / 本地 Ollama
- 真的写代码、真的画贴图、真的跑 gradle 编译，产物直接进 `mods` 文件夹

![工作台](assets/icon.png)

---

## 一、它能做什么

| 能力 | 说明 |
| --- | --- |
| 对话做模组 | 说一句中文想法，AI 规划→写代码→画贴图→建模型→检查→编译，全过程在界面上可见 |
| 真编译 | 调本机 gradle 编译 Fabric / Forge / NeoForge 工程，失败会把日志喂回给 AI 自己修 |
| 贴图工坊 | 写一句话 → 一次画 4~9 张候选 → 点一张保存。17 种方块图案（石头/圆石/砖/木板/原木/树叶/矿石/金属/水晶/布/地砖/玻璃…）+ 9 种物品形状（宝石/锭/粉/碎片/瓶/食物/工具/方块图标…），色数 4~9 档、17 套色板可点名或直接给三色，噪声按环形格点取值所以**方块图四边接得上**（界面上有 3×3 平铺小样验缝）；预览 1×~12× 整倍放大，支持 2/4/8 帧动画（含回文播放） |
| 建模工坊 | 20 种方块形态（六面同图、上下不同、柱子（带轴向）、有正面、台阶、半砖、栅栏、墙、玻璃板、十字草、地毯、活板门、火把、按钮、压力板、仙人掌、铁轨…），**每个形态都连方块状态一起写**（朝向 / 轴向 / 上下 / 连接），默认「一整套」：blockstate + 全部模型 + 物品模型 + 贴图 + 中英语言词条 |
| 模型与方块状态 | 也能单独出物品模型（可多层）、方块模型、blockstate、自定义盒子模型（`elements`）、Blockbench `.bbmodel`（可继续在 Blockbench 里改） |
| 静态检查 | JSON 合法性、贴图路径与尺寸、语言键、入口类、配方结构、大括号配对… |
| 版本矩阵 | 120 个 Minecraft 版本 × 加载器组合（1.7 ~ 26.3），带 JDK 版本提示 |
| 基岩版 | 行为包 + 资源包，一条命令打成 `.mcaddon`，不需要 JDK |
| 资产管理 | 右侧「资产」按 模组本体 / 贴图 / 模型 / 配方 / 语言 / 代码 分类，可预览、另存、开文件夹 |
| 历史版本 | 每次开工前自动快照，随时恢复；也能手动存版 |
| 分支 | 一键把当前工程复制成新分支，原工程不受影响 |
| 工程改名 | 侧栏工程名后面点 ✎ 直接改，不用跟 AI 说 |
| AI 构建 | 先把一句话拆成 3~5 条创意，挑完再开工 |
| 待办经验条 | AI 的步骤清单实时显示成「3/7」的进度条 |
| 中途插话 | 跑着的时候直接说「颜色再深一点」，会插进当前这一轮 |
| 整包导出 | 一次把源码、贴图、jar 打成一个 zip |

### 关于原站的功能，哪些没有搬

原站有些能力是**服务端/账号体系**的一部分，本地程序里没有对应物，所以没做：

- 微信扫码登录、积分/会员/排队/充值（这些属于站点运营，不是功能）
- 「模型市场」「我的资产」云端库（这是他们的服务器存储；本程序用本地工程 + 历史版本代替）
- AI 圆桌、语音输入、团队协作（需要他们的后端服务）

其余「做模组」这条主线上的功能都在，而且不依赖任何服务器。

### 逐项对照

| 原站能力 | 桌面版对应实现 |
| --- | --- |
| 对话制作（/hx/） | `renderer/js/ui/chat.js` + `electron/kernel/agent.js`，事件协议保持一致（user / say / tool / todos / usage / run_end…） |
| 事件流 SSE | `llm/client.js` 统一流式；主进程通过 `kernel:event` 推送 |
| 工具（read/write/edit/ls/grep/glob/mc_build/mc_texture/mc_check/mc_api/…） | `electron/tools/*`，同一套名字与语义，全部在本机执行 |
| 真编译检查 | `mc/build.js`：本机 gradle；JDK/Gradle 自动下载 |
| 贴图生成（GPT i 2.5 / 站内模型） | `tools/texture.js`：生图 API（可自定义）+ `core/pixel.js` 程序化像素引擎兜底（图案库、可平铺噪声、色阶、描边、色板提取、有序抖动） |
| 3D 建模 / Blockbench | `tools/model.js` + `tools/model-forms.js`：形态表驱动，形态 = 模型文件 + 方块状态 + 贴图槽；界面用真实贴图做等轴预览；`.bbmodel` 仍可继续在 Blockbench 里改 |
| 版本 × 加载器矩阵（120 条） | `mc/targets.data.json` 原样搬来 |
| 待办经验条（3/7） | `composer.setTodos` + `.xp` 组件 |
| AI 构建（拆创意） | `kernel.plan()` + `ui/plan.js` |
| 停止 / 中途插话 | `kernel.stop()` / `kernel.steer()` |
| 资产栏分类与预览 | `projects/assets.js` + `ui/assets.js` + `ui/preview.js` |
| 下载整包 | `projects/assets.bundle()`（zip 写入器自实现） |
| 历史版本 / 改名 / 分支 | `store.snapshot|restoreVersion|branch|touch`（改名界面上点 ✎ 就行） |
| 上传参考图 | `uploads:pick` + `read_image` 工具（报尺寸/主色/透明度） |
| 换模型 / 换生图模型 | 设置页的多套 profile，可随时切换 |
| 扫码登录 / 积分 / 会员 | 无（本地程序不需要） |

---

## 二、跑起来

### 直接用打包好的 exe

```
dist\LunarLoom-win32-x64\LunarLoom.exe
```

绿色版，整个目录拷走即可运行（不需要安装）。

### 命令行 `lrig`

exe 是图形程序，命令行入口是同一个包的 bin（源码目录里 `node bin/lrig.mjs ...`，
装到全局就是 `lrig`）：

```bash
lrig                      # 启动（打包版优先，没有就用源码里的 electron）
lrig doctor               # 体检：Java / Gradle / 配置 / 数据目录，一条条说清
lrig paths [--json]       # 数据目录在哪
lrig selftest             # 跑打包版自检，等价于 LunarLoom.exe --self-test
lrig version              # 版本 / 包名 / node 版本
lunar rig doctor          # 同一个程序（子命令写法）
```

### 从源码跑

```bash
npm install            # 依赖只有 electron（开发依赖）
npm start              # 启动
npm run dev            # 启动并打开 devtools 快捷键（Ctrl+I）
```

> 仓库里的 `.npmrc` 已经把 registry 指到 `registry.npmmirror.com`、Electron 运行时指到
> `npmmirror.com/mirrors/electron/`，所以 `npm install` / `npm run pack` 默认就不走境外线路。
> 想临时改回官方，`npm install --registry=https://registry.npmjs.org`。

### 打包

```bash
npm run icon     # 生成 assets/icon.png / icon.ico（已生成过可跳过）
npm run pack     # 产出 dist/LunarLoom-win32-x64/；.electron-cache 里有运行时 zip 就不再联网下载
npm run repack   # 只把当前源码重新打进已有的 app.asar（几秒，改了代码没换 Electron 时用）
```

> 包名/产品名/数据目录三处都改了的话，旧版数据会在第一次启动时从旧目录搬过来（`core/paths.js` 的
> `migrateLegacyRoot`），不用重新填 API key。

### 国内镜像（默认已开）

所有需要联网的环节都换成了实测能通的国内源，境外地址只在后面兜底。表在 `electron/mc/mirrors.js`。

| 环节 | 走哪儿 | 兜底 |
| --- | --- | --- |
| `npm install` | `registry.npmmirror.com`（仓库里的 `.npmrc`） | `registry.npmjs.org` |
| `npm run pack` 下 Electron | `npmmirror.com/mirrors/electron/` | 官方 GitHub Releases |
| 编译下 JDK | `mirrors.huaweicloud.com/openjdk/`（17 / 21 / 25）；JDK 8 走 `mirrors.tuna.tsinghua.edu.cn/Adoptium/` | Azul CDN → Adoptium 官方 |
| 编译下 Gradle | `mirrors.huaweicloud.com/gradle/` → 腾讯云 | `services.gradle.org` |
| 编译拉依赖 | 阿里云 maven（central / google / gradle-plugin） | 原仓库 |
| Forge / NeoForge | `bmclapi2.bangbang93.com/maven/` | `maven.minecraftforge.net` / `maven.neoforged.net` |
| 版本元数据 | Forge/NeoForge 同上，Fabric 直连原站 | 内置版本表 |

编译时 `mc/build.js` 会把 `cache/gradle/lunar-mirrors.init.gradle` 作为 `--init-script` 传给 gradle：
镜像仓库插在工程自己声明的仓库**前面**，原地址一个不删，所以镜像缺包时会自动回退，不会把工程编坏。
顺带把 `connectionTimeout` 压到 15s，海外源卡住时不会一条请求挂两分钟。

下载 JDK / Gradle 的大文件带断点续传：已经下了一半的文件会带 `Range` 接着下，超时按「多久没收到
数据」（120s）算而不是总时长——192MB 的 JDK 走慢速源要十几分钟，按总时长掐会留下半截 zip，
表现就是「点了好几次都装不上」。半截文件会留着，下次重试接着续。

想关掉：配置里 `build.mirrors: false`（下次编译不再带 init 脚本）。
想自己验一遍：`npm run test:mirrors:live` —— 逐个 HEAD 过去打延迟表。

Fabric 的 maven（`maven.fabricmc.net`）没有可用国内镜像，保持直连；它的依赖大头来自 mavenCentral 和 Mojang，
前者已经走阿里云。

---

## 三、第一次使用：配自己的 API

1. 打开程序 → 「设置 → 模型」
2. 点一个预设（DeepSeek / OpenAI / Claude / Gemini / 通义 / Kimi / Ollama / 中转站…），或者手填：
   - **接口格式**：`openai`（`/chat/completions`）、`anthropic`（`/messages`）、`gemini`、`custom`
   - **接口地址**：例如 `https://api.deepseek.com/v1`
   - **模型名**：例如 `deepseek-chat`
   - **API Key**
3. 点「测试连通」，看到「连通正常」就可以用了

可以同时存好几套配置，在输入框左边的「模型」按钮里随时切换。

**模型要支持工具调用（function calling）。** 如果某个本地模型不支持，把该配置的「工具调用方式」改成「提示词协议」，程序会退化成让模型用代码块描述工具调用。

### 贴图要不要 API

不需要也能用：`设置 → 贴图` 保持「不用 API（本地生成）」，程序按提示词挑色板 + 撒噪点画 16×16 像素图。
想要更好看的，配 OpenAI Images 或自己的生图接口即可，程序会自动裁方、缩到 16×16、抠白底、量化色板。

### 编译需要 JDK

- Fabric 1.20.1 → JDK 17；1.21.x → JDK 21；26.x → JDK 25（选版本界面会写）
- 第一次编译时程序会自动下载对应 JDK 和 Gradle（约 330MB，先走华为云 / 腾讯云镜像，官方地址兜底）
- 已经装过 JDK 的，在 `设置 → 工具链` 里把路径指过去，跳过下载
- 基岩版附加包不需要 JDK

---

## 三·五、两个工坊怎么用

两个工坊都是**不开对话**的小面板（顶栏「⋯」菜单里的「贴图工坊 / 建模工坊」，或首页的快捷按钮）。
它们和 AI 调的是同一份代码（`mc_texture` / `mc_model`），所以面板里点出来的和对话里做出来的完全一致。

![贴图工坊](assets/workshop-texture.png)

![建模工坊](assets/workshop-model.png)

> 这两张是 `node scripts/ui-workshops.mjs` 无头渲染出来的，候选图是像素引擎现画的真图。

### 贴图工坊

1. 写一句要画什么（「一颗发光的红宝石」「圆石地面」都行）
2. 选用途：物品（透明底）/ 方块（满铺、可平铺）/ 界面图标；再选图案（或形状）、尺寸、色数、**色板**
3. 点「换一批」，或者直接「保存这张」—— 一次画 4~9 张候选，**点一张定稿**再保存
4. 大图预览用 `1× / 2× / 4× / 8× / 12×` 换倍数（点图也能换）；透明处铺棋盘格，方便看边缘
5. 方块用途额外给一块 **3×3 平铺**小样：接缝只有连起来看才发现，单看一张永远看不出

几条经验：

- **方块图必须四边接得上。** 图案的噪声按环形格点取值，16×16 铺一墙也没有接缝；砖、木板、地砖这些结构型图案，缝也放在能回绕的位置。
- **色数越少越像原版。** 16×16 用 5 档色阶就够，7~9 档留给 32/64 的大图。
- **色板要么自动、要么点名。** 「自动」按描述里的关键词挑（红宝石→红、石头→灰）；做一套系列方块时把色板钉死，十几块才是同一个色系，不然 AI 每块给你的红都不一样。17 套色板外加直接填 `base/shade/light`。
- **候选图就是最终图。** 保存时带同一个种子，存进工程的和你挑的那张一字节不差。
- 动画选 2/4/8 帧会同时写同名 `.mcmeta`；勾「回文」会正放一遍再倒放，循环处不跳。

文件落在标准位置：Java 版 `assets/<modid>/textures/{block,item,gui}/<名字>.png`，基岩版 `RP/textures/{blocks,items}/`。

### 建模工坊

默认是「**一整套方块**」—— 这正是新手最容易缺东西的地方，缺一样游戏里就立不起来：

| 一次写什么 | 少了会怎样 |
| --- | --- |
| `blockstates/<名字>.json` | 方块拿起来就是紫黑格 |
| `models/block/*.json`（按形态 1~5 个） | 同上，或者形状不对 |
| `models/item/<名字>.json` | 物品栏里是紫黑格 |
| `textures/block/*.png`（勾了「顺手画贴图」） | 模型在，贴图是黑白格 |
| `lang/zh_cn.json`、`en_us.json` 词条 | 显示成 `block.modid.ruby_block` |

形态决定「模型 + 状态」这一对怎么写，20 种覆盖日常绝大部分：

- 立方体系：六面同图 / 上下不同 / 柱子（带轴向 `axis=y|z|x`）/ 有正面（`facing` 四朝向）
- 连接系：栅栏 / 墙 / 玻璃板 —— 用 `multipart`，东南西北各一条规则
- 交互系：台阶（朝向 + 上下）、半砖（下 / 上 / 双层）、活板门（朝向 + 上下 + 开合）、按钮（六面 + 按下）、压力板
- 装饰系：十字草、染色十字草、地毯、火把、仙人掌、铁轨

几个要紧的点：

- **贴图槽按形态自动出**：选「上下不同」就给你 top / bottom / side 三格；留空就按「名字 + 面」命名（`ruby_top`、`ruby_side`）。
- **怎么看效果**：面板下方是按形态摆姿势的等轴预览，有贴图就用真图贴上去（生成完再看就是工程里那份）。
- **缺图会明说**：生成后会检查模型引用的贴图在不在，缺哪些直接列出来（进游戏是黑白格，不会静默）。
- **状态要和你 Java 方块注册的一致**：资源层写的是 `facing=…`、`axis=…` 这些属性；你的方块没有 `lit` 之类的属性，就别照熔炉那套写。台阶目前只写「直的一段」，没写 `shape=inner_left/outer_right`（那需要方块自己注册 shape 属性）。

给 AI 用同样的能力：`mc_texture` 多了 `pattern` / `shape` / `colors` / `seed`；`mc_model` 用 `kind:"set"` 加 `paint:true`，就是「一整套，顺手把贴图画了」。

---

## 四、代码结构

```
electron/                     主进程（Node）
  main.js                     开窗、自定义协议、菜单、自测入口
  preload.js                  contextBridge：渲染层唯一入口
  selftest.js                 界面自测（--self-test）
  ipc/router.js               所有 IPC 通道，一个通道一个 handler
  core/
    paths.js                  数据目录布局 + 越界防护
    config.js                 用户配置（多套模型 profile、掩码读写）
    logger.js                 滚动日志
    png.js                    PNG 编解码 / 最近邻缩放 / 抠白底 / 量化
    pixel.js                  像素贴图引擎：可平铺噪声、图案库、色阶、描边、色板提取、有序抖动
    zip.js                    极简 zip 写入器（整包、.mcaddon 用）
  llm/
    client.js                 四种接口格式的统一流式实现（含工具调用）
    presets.js                设置页的「一键选厂」
    tokens.js                 token 估算（画上下文条）
  kernel/
    agent.js                  智能体循环：流式、工具、压缩、插话、子代理
    prompts.js                系统提示词（含各加载器要点）
  tools/                      模型能调用的工具，一个文件一组
    fs.js                     read / write / edit / ls / glob / grep / delete
    texture.js                mc_texture（生图 API + 程序化兜底）
    image.js                  read_image（读参考图：尺寸/主色/透明占比）
    model.js                  mc_model（物品/方块模型、blockstate、整套方块、自定义盒子、bbmodel）
    model-forms.js            20 种方块形态：模型文件 + 方块状态 + 贴图槽 三件套
    check.js                  mc_check（静态检查）
    build.js                  mc_build（gradle / .mcaddon）
    mcapi.js                  mc_api（版本矩阵、原版 ID、注册写法）
    web.js                    web_search / web_fetch（需配置）
    shell.js                  bash（有黑名单）
    subagent.js               派帮手
    todo.js                   todo_write / update_goal
    index.js                  注册表 + 统一执行入口
  mc/
    targets.js / targets.data.json   120 条版本矩阵
    mirrors.js                国内镜像表（npm / JDK / Gradle / maven）+ gradle init 脚本
    resolve.js                maven 元数据取版本（带缓存与离线兜底）
    scaffold.js               脚手架调度 + PNG 图标生成
    templates/                fabric / forge / neoforge / bedrock 模板
    build.js                  编译流水线
    toolchain.js              JDK / Gradle 发现与自动下载
  projects/
    store.js                  工程、对话记录、快照、分支
    assets.js                 资产扫描 / 整包导出 / 文件预览

renderer/                     界面（原生 ES module，无构建步骤）
  index.html                  单页结构
  styles/                     tokens / app / chat / panels
  js/app.js                   编排层
  js/api.js                   IPC 封装 + toast
  js/ui/                      chat / composer / assets / settings / newproject / plan / preview / texture / model
  js/lib/                     dom 小工具、迷你 markdown

scripts/                      测试与打包
  e2e.js                      端到端：假模型 → 建工程 → 跑一轮 → 断言文件与事件（62 条）
  tools.js                    工具层契约：每个工具的正常用法 + 越界/坏参数（43 条）
  kernel.js                   模型不听话时内核不崩：错工具名、半截 JSON、重试、停止、压缩（29 条）
  build.js                    编译流水线：假 gradle 验产物挑选、错误提取、超时、取消、下载续传、JDK 选择（32 条）
  scaffold.js                 116 个目标逐个建工程 + 代表目标过静态检查（11 条）
  core.js                     PNG / ZIP / 路径防护 / 配置 / 资产扫描（22 条）
  texture-api.js              生图接口出图：请求格式、抠底、缩图、失败退回、帧带（20 条）
  pixel.js                    像素引擎：确定性、17 种图案、平铺接缝、结构、色板、描边（25 条）
  model.js                    建模：20 种形态、旋转与状态映射、整套生成、缺图检查（41 条）
  ipc-workshops.js            工坊的 IPC 层：参数/色板透传、候选=成品、坏工程的人话报错（31 条）
  mirrors.js                  国内镜像：顺序 / init 脚本内容 / 编译接线（24 条）
  ui-smoke.mjs                jsdom 里把界面跑一遍（32 条）
  contracts.mjs               接缝一致性：IPC 通道、元素 id、协议加载、[hidden] 规则（34 条）
  ui-click.mjs                真浏览器里把每个按钮点一遍（76 条，含命中测试）
  ui-preview.mjs              真浏览器渲染一张界面截图
  ui-workshops.mjs            真浏览器渲染两个工坊并核对 DOM（候选/槽位/预览画布）
  pack.mjs                    打包 exe
  make-icon.js                生成图标
tools/mock-llm-server.cjs     本地假模型服务（同一份剧本可吐 OpenAI / Anthropic / Gemini 三种格式）
```

### 数据放在哪

`%APPDATA%\LunarLoom\`

```
config.json          你的配置（API key 在这里，明文，本机文件）
projects.json        工程索引
projects/<id>/       project.json / workspace/ / transcript.ndjson / versions/ / uploads/
toolchain/           自动下载的 JDK、Gradle
logs/app.log         运行日志
```

设置 → 关于 里有「打开数据目录」。

---

## 五、测试

```bash
npm test                    # 全部十三套，共 406 条断言
node scripts/e2e.js         # 端到端（62 条）
node scripts/tools.js       # 工具层契约（43 条）
node scripts/kernel.js      # 内核韧性（29 条）
node scripts/build.js       # 编译流水线（32 条）
node scripts/scaffold.js    # 版本矩阵脚手架（11 条，约 20 秒）
node scripts/core.js        # PNG / ZIP / 路径 / 配置 / 资产（22 条）
node scripts/pixel.js       # 像素引擎：确定性 / 图案 / 平铺 / 色板（25 条）
node scripts/texture-api.js # 生图接口（20 条）
node scripts/model.js       # 建模：形态 / 旋转 / 整套 / 缺图（41 条）
node scripts/ipc-workshops.js # 工坊走 IPC：参数/色板透传、候选=成品（31 条）
node scripts/mirrors.js     # 国内镜像：候选顺序 / init 脚本 / 编译接线（24 条）
node scripts/ui-smoke.mjs   # 界面冒烟（32 条）
node scripts/contracts.mjs  # 接缝一致性（34 条）
node scripts/ui-preview.mjs # 无头浏览器真渲染一遍界面并截图（不参与 npm test）
node scripts/ui-workshops.mjs # 无头浏览器渲染两个工坊并核对 DOM（不参与 npm test）
```

**端到端**会起一个假模型服务（`tools/mock-llm-server.cjs`），它按剧本流式吐字并调用工具，
所以不需要任何 API key 就能验证「一句话 → 文件 → 贴图 → 检查 → 编译 → .mcaddon」这条全链路。
同一份剧本它还能用 Anthropic（`/messages`）和 Gemini（`streamGenerateContent`）的线上格式吐出来，
所以三种接口格式的适配器是被真的跑过的，不是「大概是那样」。

**工具层**把每个工具都过一遍：正常用法要出对的文件，越界路径 / 坏参数要出「人话报错」而不是异常
—— 模型的下一轮自我修正全靠这些报错。

**内核韧性**专门喂坏输入：模型猜错工具名、参数是半截 JSON、接口抖动、用户跑到一半喊停、
上下文塞满、步数用完。要的结论只有一条——不崩，而且把话说清楚交回给模型。

**编译流水线**用一个假 gradle 跑，所以不需要真 JDK 就能验产物挑选（`-sources`/`-dev` 要排除）、
错误行提取、「退出码 0 但没 jar」、超时、取消这几件最容易错的事。

**生图接口**起一个假画图服务：验请求格式（prompt 是否补成像素画语境、鉴权头、尺寸）、
拿回图之后的裁方/缩图/抠白底/减色、接口挂了能否退回本地算法、以及 `{{prompt}}` 这类模板变量。

**国内镜像**（`mirrors.js`）做两件事：一是候选顺序必须是「国内 → 官方兜底」，不许把官方排前面
或者忘掉兜底；二是真的起一次编译（假 gradle），断言命令行里带了 `--init-script`、脚本内容里
镜像仓库排在原仓库前面、`connectionTimeout` 被压到 15s，以及关掉 `build.mirrors` 之后命令行干净。

镜像本身能不能通由 `npm run test:mirrors:live` 逐个 HEAD 过去打延迟表——那是联网的，不进 CI。

**像素引擎**（`pixel.js`）盯的是「画出来的东西对不对」：同一个种子必须一字节不差（否则候选图和落盘的会对不上）、
17 种图案都能画、噪声类图案的边缘跳变不能比内部大（方块图靠这个平铺）、砖/木板/棋盘按结构验，
物品形状必须「中间实、边角空」并带暗边，色板提取与有序抖动也要真的收得住颜色。

**建模**（`model.js`）盯的是「这几份文件凑起来游戏认不认」：每个形态的 parent 都在原版白名单里、
朝向/轴向/上下这些旋转对不对、一整套该写的文件数量与位置、缺图要能报出来、
自定义盒子模型不能带 `parent:null`（那会让整个模型失效）、形态写错要给人话报错。

**工坊走 IPC**（`ipc-workshops.js`）测的是界面和工具之间那一层：用一份假的 electron 模块把 `ipcMain` 接过来，
直接调 router 注册的 handler。它专抓「工具本身全绿、但字段名对不上」这类错 ——
`shape` 写成 `form`、`seed` 被吞掉、`files` 没回传，界面就是看着成功、其实什么也没做。
最要紧的一条是「**候选 = 成品**」：界面上挑中那张候选的种子拿去落盘，两者必须一字节不差。

**界面冒烟**用 jsdom 把 `index.html` + `renderer/js/*` 真的跑起来（配一份假的 `window.api`），
检查元素、回放、事件流、弹层、贴图工坊（出候选 → 挑一张 → 保存）都能正常工作。

**接缝一致性**查那些「跑一遍也看不出来、但一定会炸」的地方：preload 暴露的通道和主进程注册的
通道对不对得上、`app.js` 要取的 id 在 html 里存不存在、模块之间 import 的具名导出有没有真的导出、
JS 里用到的 CSS 类有没有样式、界面是不是走 `app://` 加载（不能是 `file://`）。

**无头浏览器预览**（`npm run preview`）拿系统里的 Edge/Chrome 无头模式真的渲染一遍 `index.html`，
顺手截图到 `.out/ui-preview.png`。它专门补 jsdom 的两个盲区：真浏览器的 CSS 级联、真浏览器的模块加载。

**两个工坊的截图**（`node scripts/ui-workshops.mjs`）走同一条路，但候选图是拿像素引擎**现画**的
（转成 dataURL 塞进假接口），所以图里那几格 16×16 就是工坊真会画出来的东西。
它除了出 `.out/texture-workshop.png`、`.out/model-workshop.png`，还会把面板里的关键事实读回来核对
（候选几张、选中几张、形态几个、贴图槽几个、预览画布多大、写了几个文件）。

**按钮走查**（`npm run test:ui`）把界面上每一个按钮都点一遍（93 条）：开弹层、切分页、填表保存、
发消息、停内核、存快照、恢复版本、打包、改名、删工程、⋯ 菜单的五个动作、两个工坊的出候选/换一批/整套生成……
每条都用 `elementFromPoint` 做命中测试，问的不是「hidden 变没变」，而是「点下去到底点到了谁」。
「设置弹层被欢迎页盖住」那种 bug 只有这个测法能抓出来。

想手动体验假模型：`npm run mock`。它同时提供三种格式：
OpenAI 兼容填 `http://127.0.0.1:8787/v1`、Anthropic 填同一个地址、Gemini 填 `http://127.0.0.1:8787/v1beta`，key 随便写。

> 这个项目在无显示环境里跑不起来 Electron 本体（`electron.exe` 启动即崩在图形初始化），
> 所以界面的验证靠 jsdom 冒烟 + 一致性检查 + 无头浏览器截图，Electron 窗口本身需要在有桌面的机器上开。

### 两个只有真浏览器才看得出来的坑（已经踩过）

界面卡在「正在打开工作台…」的时候，原因是这两个，现在都修好了，也都加了回归检查：

1. **Chromium 拒绝执行 `file://` 下的外部 ES module。** `<script type="module" src="js/app.js">`
   在 `file://` 页面上会被 CORS 直接拦掉——JS 一行都不跑，`hidden` 不会变，启动屏永远在。
   CSS 是能加载的，所以界面看起来「挺正常，就是不动」。
   修法：主进程注册 `app://` 协议加载界面（`registerSchemesAsPrivileged` + `protocol.handle`），
   并且 `.js` 必须回 `text/javascript`。
2. **`hidden` 属性被组件自己的 `display:flex` 盖掉。** UA 样式表里的
   `[hidden]{display:none}` 优先级最低，`.boot`/`.modal`/`.shell` 都写了 `display`，
   于是 `boot.hidden = true` 之后它照样铺在最上面。
   修法：`tokens.css` 里加 `[hidden] { display: none !important; }`。

这两个 jsdom 都测不出来（它不执行 CORS，也不实现 `!important` 级联），
所以才有 `npm run preview`：用真浏览器渲染一遍再截图。

3. **弹层被欢迎页盖住。** `.modal` 的 z-index 是 80，欢迎页是 90 —— 第一次进来点「开始配置」，
   设置弹层其实开了，但压在欢迎页下面，看起来就是「点了没反应」。现在弹层统一 130。
4. **保存设置后弹层不关。** `save()` 存完就走，弹层留在原地，人以为没生效。现在存完自动关。
5. **配置还没读回来时点分页会崩。** `renderTab()` 直接读 `this.cfg.llm`，读到 null 就抛异常，
   界面上什么都不发生。现在读配置期间标签禁用 + 有兜底提示。
6. **校验失败静默返回。** 新建工程名字空着、贴图工坊提示词空着，以前只是把光标挪回去，一句提示都没有。
   现在会写清楚缺什么。

---

## 六、常见问题

**Q：一直卡在「正在打开工作台…」**
先看 `%APPDATA%\LunarLoom\logs\app.log`。想一次问清楚，就在命令行跑：
`"LunarLoom.exe" --self-test` —— 它开一个隐藏窗口把界面真的跑一遍，
把每一项的结果写进 `%APPDATA%\LunarLoom\ui-selftest.json`。

**Q：界面出来了但一片空白 / 按钮没反应**
按 `Ctrl+R` 重新加载。底部红色条会显示渲染层的报错（以前是悄悄什么都不发生）。

**Q：编译提示「没有找到 JDK」**
设置 → 工具链 → 点「下载 JDK 21」；或自己装一个 Temurin JDK，把路径填进去。

**Q：Forge/NeoForge 第一次编译特别慢**
要下载 Minecraft、映射表和一堆依赖，几分钟正常。之后再编就快了。

**Q：AI 一直说「读不到文件」**
它给的路径必须在工程根目录内（程序会拦越界路径）。让它先 `ls` 看一眼结构。

**Q：模型不调工具，只在文字里说要做什么**
换成支持 function calling 的模型，或把该配置的「工具调用方式」改成「提示词协议」。

**Q：改了 AI 写坏的代码，想回到刚才**
右侧「资产 → 历史版本」挑一版恢复；当前状态会先存一份「恢复前」。

**Q：能不能装到别台电脑**
整个 `dist/LunarLoom-win32-x64` 目录拷过去就能跑。工程数据在 `%APPDATA%`，想带走就把数据目录一起拷。

---

## 许可

本程序为个人向的移植实现，代码可自由使用。Minecraft 相关名称与素材归 Mojang / Microsoft 所有。
