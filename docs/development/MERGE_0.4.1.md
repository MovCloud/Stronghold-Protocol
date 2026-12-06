# 上游 v0.4.1 合并执行方案

对象：tag `v0.4.1`（`3af8a386`，上游 master HEAD 与 tag 同一提交）。基线：本仓库 `v0.3.3`（`f07b8965`）。
当前：`master = 3af8a386`（已 fast-forward 并推送 `origin/master`），`fork/main = ae3a8728`（基线 + 15 个本地提交）。
合并分支：**`fork/integration-0.4.1`**（从 `fork/main` 切出，验证通过后再并回 `fork/main`）。

本文只记录范围与决定，**尚未开始合并**。试合使用
`git merge-tree --write-tree --name-only fork/main v0.4.1`，不写工作树、不产生合并提交。

## 0. 为什么不按 0.4.0 → 0.4.1 分两次

0.4.1 是 0.4.0 在同一 master 上的线性后继，合 0.4.1 自动包含 0.4.0 的全部提交。分两次只会让同一批
规则 / 数值 / 干员 / 文档解两遍冲突，第二遍还要重解第一遍的结果。0.4.0 与 0.4.1 之间的排查已由上游完成。
版本痕迹记在 CHANGELOG 与 tag 上即可，不需要两个合并提交。

## 1. 规模与试合结果

| 指标 | 数量 |
|---|---|
| 上游 `v0.3.3 → v0.4.1` 提交 | 902（其中 `master` 上一位置 `c7cea5a9` 之后 178） |
| 上游改动文件 | 1269 |
| fork 累计改动文件（`v0.3.3 → fork/main`） | 3795 |
| 两边都改过 | 412 |
| 上游单独改动（直接合入） | 857 |
| 两边都改、自动合并成功 | 188 |
| 两边都改、文本冲突 | **224** |
| fork 单独改动（原样保留） | 3383 |

自动合并成功的 188 个文件同样要复核：上游改签名、改名、删导出时，文本不冲突但语义会断。

## 2. 本轮决定

| 项 | 决定 |
|---|---|
| wild（狂野模式） | **本轮不动**：`synthetic: true`、现有条目与 `season` 保持。上游 `act3autochess@V3_1` 作为第 5 个官方版本原样加入 |
| wild 收录规程 | 合并完成后另起任务：`synthesizeWild` 来源列表、并集规则、anchor 顺序、`season` 取值 |
| 团队速查 / peek | 4 个 add/add 全部取上游 v0.4.1 版本（`server/match/match/peek.js` 与 3 个测试）。fork 的 `8cdf423f` / `e5c6a424` / `c726d46b` / `771ff4f3` / `d085bd9c` 本轮视为被上游取代；后续优化走 flyout 分支回馈上游 |
| 标题页 `screens/title.js` / `title.css` | **维持 fork 的删除**（基线提交 `156b9230` 起就不存在）。`public/index.html` 是自动合并文件，需手动去掉上游带进来的 `/css/screens/title.css` 链接；`main.js` 取 fork 的 router 侧 |
| 合并路径 | `fork/integration-0.4.1` 上一次性合 `v0.4.1`，验证通过后再并回 `fork/main` |

### 备忘（合并完成后再评估）

- **标题页按版本切换背景**：0.4.1 的首屏在规程开局时用规程开场动画的最后一帧作背景
  （`ui/regulationFilm.js`）。fork 没有标题页，这条暂不引入。后续若要补，方向是"按当前版本选择首屏背景资源"
  （规程 → 开场末帧；盟约 → 赛季大厅底图），实现前先确认是否需要恢复标题页本身。
- **应用版本号**：合并后 `shared/constants.js` / `package.json` 的版本号口径要定（跟上游 `0.4.1`，
  还是 `0.4.1-fork.x`）。属于发布口径，不阻塞解冲突。

## 3. 冲突范围（大致）

### 3.1 必须做设计决策（约 10 个）

| 文件 | 冲突内容 |
|---|---|
| `shared/versions.js` | 上游新增 `family: 'regulation'`、`LOBBY_DEFAULT_VERSION = act3autochess@V3_1`、第 5 个版本；fork 新增 `synthetic` 字段、`wild` 条目、`officialVersions()`。取上游 + 追加 fork 三处 |
| `server/versions.js` | 版本集构建；上游 +71 行，fork +10 行 |
| `server/index.js` | 启动接线；fork 的内容管理 / wild / 管理台接线 vs 上游 0.4.x 新模块 |
| `server/http/config.js` | 配置解析；fork +159 行 vs 上游 +28 行 |
| `server/lobby.js` | 冲突最重的单文件：fork +1469 行 vs 上游 +492 行 |
| `server/net.js` | peek / 速查通道与上游连接层 |
| `shared/protocol.js` | 两边各自新增消息类型（fork +273、上游 +79），必须逐消息取并集，不能整文件选边 |
| `shared/constants.js` | 上游规程常量 vs fork 扩展常量 |
| `server/plugins/contentSets.js` | 内容集与版本绑定 |
| `schemas/plugin.schema.json` | 上游新增 `versions` 等字段，保留 fork 扩展字段 |

### 3.2 按目录的冲突分布

| 组 | 数量 | 处置策略 |
|---|---|---|
| 规则引擎 `server/match/` 31、`server/sim/` 5 | 36 | 以上游 0.4.1 规则为底，回贴 fork 的 peek / 速查注入与容量决定（见 `DECISIONS.md`） |
| 前端 `public/js/` 50、`public/css/` 17、`public/i18n/` 4、`public/dev/` 2、`public/studio/` 1 | 74 | 上游 0.4.1 界面重构（主题、协议数据库、物资调配处）vs fork 的皮肤 / 设备 / 表情 / 速查栏，逐文件判断 |
| 测试 `test/`（ui 34、golden 11、match 8、根 10、其余 8） | 71 | 以上游测试为基线，保留 fork 增补用例；golden 重新生成 |
| 文档 `docs/`（根 6、design 5、research 1） | 12 | 按 `FORK.md` 的上游→本仓库路径映射处理 |
| 数据 `data/`（i18n 4、assets、backups、版本 config） | 7 | 单行 JSON，不能手工合：取上游 0.4.1 后跑生成器回灌 fork 的增量 |
| 工具 `tools/` | 9 | 取上游 + 保留 fork 的提取 / 打包改造 |
| 根文件 `CHANGELOG.md`、`NOTICE.md`、`README.md`、`.gitattributes` | 4 | 手工合并 |
| `shared/` 4 | 4 | 见 3.1 |

### 3.3 特殊冲突

- **add/add 4 个**：`server/match/match/peek.js`、`test/match/peek.test.js`、`test/match/teammate-flyout.test.js`、
  `test/ui/team-flyout.test.js` —— 同一功能两条线，按 §2 取上游。
- **modify/delete 2 个**：`public/css/screens/title.css`、`public/js/screens/title.js` —— fork 删除、上游修改，
  按 §2 维持删除。

### 3.4 不在冲突列表、但合并后要接线的 fork 独有模块

`public/admin/*`、`server/playerAdmin.js`、`server/content/*`：上游 0.4.x 没有这些路径，文本不冲突；
合并后要让内容管理识别第 5 个官方版本，并核对 `runtime/versions.json` 与 `SP_VERSIONS` 的口径。

## 4. 执行顺序（待批准）

```bash
# 0) 工作树现有 6 个改动先归属（提交到 fork/main 或 stash），合并前必须干净
# 1) 保护分支
git branch backup/fork-main-pre-0.4.1 fork/main
# 2) 在集成分支上干合
git switch fork/integration-0.4.1
git merge --no-commit --no-ff v0.4.1
# 3) 按 §5 分组解决
```

## 5. 分组解决顺序

1. **数据**：`data/*` 取上游后重建，不手合。
2. **版本 / 协议 / 常量**：`shared/versions.js` → `shared/constants.js` → `shared/protocol.js` → `server/versions.js`。
3. **服务端接线**：`server/http/config.js` → `server/lobby.js` → `server/net.js` → `server/index.js` → `server/plugins/contentSets.js`。
4. **规则引擎**：`server/match/*`、`server/sim/*`，按 `DECISIONS.md` 逐条核对。
5. **前端**：`public/js/*`、`public/css/*`、`public/i18n/*`。
6. **测试与 golden**：以上游为基线，重生成 golden，补 fork 用例。
7. **文档**：按路径映射；`CHANGELOG.md` 记录合并来源提交。

## 6. 验收

- `npm ci` + `npm test` 全绿（Node 24；`Dockerfile` 已是 `node:24.22.1-alpine`，不需要换基础镜像）。
- `/healthz` 的 `versions.enabled` 含 5 个官方版本与 wild；`default` 为 `act3autochess@V3_1`。
- 内容管理面板能列出并勾选 5 个官方版本；wild 仍按原口径默认关闭。
- 大厅进规程房间、单人 / 同盟各跑一局；团队速查侧栏可用。
- 精简包与镜像打包通过；六挂载 `docker run` 部署回归（`docs/operations/DEPLOY.md`）。

### 6.1 验收结果（2026-12-05，本工作树）

全量 `node tools/test-run.mjs`：13365 项中仅剩 2 项失败，均为本地资产/环境限制，不是合并代码问题，在有完整资产与游戏客户端的环境应通过：

- `test/assets.test.js`「every manifest path exists on disk」：`data/assets.json` 的 outfit 2899、皮肤 106、SFX 38 个文件本地不存在。outfit 的抓取器不在本仓库（作者私有管线产物），`tools/fetch-assets.mjs` 无法生成；outfit 是 fork 独有功能，其清单条目保留。
- `test/feedback1d-models.test.js`「the committed metadata is what the extracted models parse to」：本地 `public/assets/local/spine/enemy` 是旧抽取（atlas 为 `pma: true`），提交的元数据是 `pma: false`；需用游戏客户端重跑 `tools/local-extract` 对齐。

另：本轮结论是主 `data/` 保持 act2autochess（`REFERENCE_VERSION`），不按 act3 重建；依赖官方缓存的测试改为按「缓存所属赛季」比较。

## 7. 本轮不做

- 合并阶段不改 wild 的 `season`、不把规程并入 wild 合成；合并完成后已另起任务完成（wild 的 `season` 取最新一期 `act3autochess`、family 继承最新来源，入口在娱乐模式卡片，见 DECISIONS D042）。
- 不恢复标题页。
- 不单独合 0.4.0。
