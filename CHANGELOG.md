# 更新日志

## 0.1.5 — 2027-01-01

- **高风险修复**：修复冷唤醒闲置成员丢失标准预设工具——`ensureAgent` 原先尝试的 `sessionController.resume` 在宿主公共 service 上不存在，回落到裸 `agents.resume` 而跳过 preset composition；改为优先调用 `sessionController.resolveAgent(sid)`（返回 `{agent}` / `{error}`），解包 agent、把错误转为明确异常，保留旧 `resume` surface 兼容，裸 `agents.resume` 仅作最后兜底。此前已受影响的在线会话需重启 DSH 或重新打开会话恢复标准工具。
- 声明宿主要求：`package.json` 新增 `engines.dsh` 为 `>=0.3.0-rc.1 <0.4.0-0`；支持 DSH 0.3.0-rc.1 及之后的 0.3.x，DSH 0.4.x（含 0.4.0-rc.1）会被宿主判定为不兼容；README 同步。
- 暂停提示：运行视图 `stage_result` 自动暂停改为 sticky 红框浮顶（与 `recovery_check` 一致）；保留 `network_outage`、`recovery_check`、`lock_conflict` 等原有浮顶提示及等待授权/等待用户输入/用户手动暂停的原横幅；不新增跨页签横幅。
- 测试：新增 `tests/cold-wake.mjs`（冷唤醒走 `resolveAgent`、零裸 `agents.resume`、Agenda 正常送达）与 `tests/ui-banners.mjs`，全程 14 套离线测试全部通过。
- 文档：README 更新到 0.1.5；RELEASE_NOTES 附置顶高风险提醒与 0.1.5 高风险修复项，并按发版口径保留 0.1.4 / 0.1.3 / 0.1.2 / 0.1.1 / 0.1.0 旧版本内容。

## 0.1.4 — 2026-12-29

- 新增往期大会整会软删：往期列表新增「删除所选会议（N）」，二次确认后将整条会议目录软删至数据目录的 `.meetingtrash/<meetingId>__<时间戳>/`；仅允许 `CLOSED` 大会，活动/暂停/草稿会被拒绝并明确报错；成功移动后从往期列表与内存会议表移除并清理旧底账定时器。
- 回收站自动清理：默认保留 7 天，由启动恢复与周期扫描清理过期条目（可用 `WHALEMEETING_TRASH_RETENTION_MS` 调整）；原「删除所选底账」仍只直删 `transcript.jsonl`，保留 `minutes.md` 与 `meta.json`。
- 新增只读工具 `conference_history`：只列出调用会话本人参会的已结束、最终纪要仍存在且未被删除的大会，返回 `id / title / closedAt / minutesPath`，不返回纪要正文；只扫描 `meetings/`，不列 `.meetingtrash`、进行中或未参会的大会。支持可选 `keyword`（标题 + 纪要正文，不区分大小写）、`month`（`YYYY-MM` 本地年月）与 `page`（默认 1）；始终分页，每页最多 5 条，返回 `page / pageSize / total / totalPages / hasMore / meetings / note`；非法 `page`/`month`/`keyword` 返回明确错误，越界页返回空列表。
- 阶段流程图连线升级：新建大会画布与运行视图改用圆角正交折线箭头，带卡片障碍避让（有界 A*，失败回退外部绕线）、统一节点端口分配与分道，减少平行线重叠；阶段卡片四边接口点缩小为 7px，连线/箭头绘制在上层，拖拽预览从按下的接口点出发。
- 修复：新建大会阶段 key 为数字而节点查找按字符串时，连线后会触发端口分配异常并导致整个面板白屏；统一按字符串键查找并补充回归测试。配置页走线路由按阶段、位置、连线缓存，拖拽预览不再重复重算整图。
- `package.json` 补充 npm 搜索关键词。
- 测试：新增 `tests/meeting-trash.mjs`、`tests/history-tool.mjs`、`tests/flow-routing.mjs`（含数字阶段 key 回归），与原有用例共 12 套离线测试全部通过。
- 文档：README、RELEASE_NOTES 更新到 0.1.4；RELEASE_NOTES 汇总 0.1.4 / 0.1.3 / 0.1.2 / 0.1.1 / 0.1.0。

## 0.1.3 — 2026-12-27

- 明确阶段层级与并行成员规则：根阶段为第 1 层，其它阶段为 `1 + max(直接前驱层级)`；同层并行阶段只允许同一主持人共用（同一会话须在涉及的该层所有阶段中均为该阶段主持人）；普通成员不得在同层并行阶段重复（含主持人兼任与普通成员混用的同层重叠）；不同层级可复用同一成员；服务端 `create` 与启动 DRAFT 时硬校验，错误写清层级、涉及阶段与成员。
- 新建/编辑大会 UI 按 DAG 实时计算层级：阶段卡片显示层级标签，成员选择提示同层并行冲突，阶段保存、创建/启动时拦截并定位冲突，改主持人/删冲突后实时解除；冲突详情与服务端校验同口径。
- 公告拆分与合并：抽出 Conference Summary（会议级固定内容）与 Stage Agenda（本阶段内容、stageId、nonce、前驱纪要、proxy 说明）；同一主持人在同场大会主持多个阶段时 Summary 最多完整发送一次；同批启动合并为一条消息（一份 Summary + 多段各自 Stage Agenda）；同层后续追加启动只补该阶段 Agenda；普通成员与不同层级各自按阶段公告，阶段收尾顺序、proxy 行为与跨大会独占锁不变。
- 检查点新增 `summarySent` 轻量标记（旧状态缺字段按未发送处理），用于恢复后避免共用主持人的 Summary 重复；已公告阶段不重复公告的既有恢复行为保持。
- 新增 `tests/parallel-rules.mjs` 覆盖层级计算、同层普通成员重复/主持+普通成员混用拒绝、同层共用主持人允许且 Summary 只一次、同层后续补 Agenda、不同层级复用、按 stageId 路由等；原有 8 套测试全部通过。
- 文档：README 补充阶段层级、并行成员规则与共用主持人公告说明；RELEASE_NOTES 汇总 0.1.3/0.1.2/0.1.1/0.1.0 简述；公开文档净化。

## 0.1.2 — 2026-12-26

- 公开池开启时，`conference_send` 的 `to:"all"` 不填 `visibility` 默认 `public`；指定具体会话默认 `private`，仅用于单独确认；显式 `visibility` 仍可覆盖。
- 公开可见消息直接投递直接收件人（进收件箱 + 正常门铃 + `conference_wait` 直接取到；忙碌时排队、turn 结束继续送达），同时写入公开池共享；直接收件人与发送者自动标记已处理，不重复出现在其公开池 `unread`、不重复收公开池提醒；非直接收件人才收提醒。
- 公开池提醒与 `unread` 共用 `last_seen` 游标；新 public 消息立即触发软 steer 提醒（标准成员只报条数、不附正文；proxy 非直接收件人推公开池正文摘要）；软提醒送达前刷新条数，已读过期提醒自动丢弃；`conference_public` 读取旧线程/范围不再把提醒游标推到池尾。
- 忙/闲识别按宿主真实会话状态：主持人长 turn 运行中或等待授权/输入时不发闲置“请活跃起来”提醒，turn 结束才计闲置；门铃延后/重放、公开提醒立即投递、插话均用 `sessionController.state` 刷新忙闲（查不到回退 `S.busy`）；插话要求目标确实在运行 turn。
- `conference_complete` 的 `partial` 语义补清：目标未全达成但有可交接部分成果用 partial 且必须填 partialReason（差什么/为什么/下游注意什么），阶段 COMPLETED 并推进下游不暂停；completed 仅用于全部达成并已验证；abandoned/failed/blocked 才暂停。工具描述、Agenda 提示、proxy 说明与 README 同步。
- 三个特殊模式（minimal / ptc / chat）proxy 补齐：保留既有无工具回传区块采集/校验/代发/回执/去重，新增直接收件人消息内容注入（【鲸鱼娘大会·会议消息】，不要求 conference_wait）与公开池内容摘要推送（【鲸鱼娘大会·公开池摘要】，非直接收件人 proxy 成员）并推进其未读游标；proxy 插话与 chat 主持人 proxy 收尾验证通过。
- 新增/更新测试：`tests/public-delivery.mjs`、`tests/public-steer.mjs`、`tests/proxy-modes.mjs`（minimal/ptc/chat 完整大会，含 chat 主持人收尾）、`tests/activity-accuracy.mjs`；原有 core-meeting/lock-fifo/recovery-restart/stage-notices 保持通过，共 8 套全过。
## 0.1.1 — 2026-12-26

- 用户沟通规范：默认规范新增第 5 条——需要用户回答、确认或授权时优先使用 `ask_user_question`；需要给用户留言/提交待阅时使用 `conference_send` 的 `to:"user"`；阶段 Summary、默认规范与 `conference_send` 工具说明均明确提醒，不要只在普通回复正文提问或等待用户切屏。
- 用户待阅醒目提醒：面板顶部任意页签显示醒目待阅横条（含大会名与条数、点击进入对应大会）；运行视图顶部显示「查看并处理用户待阅」提示条并可一键打开待阅；侧栏入口由小圆点改为数字角标。
- 公开池提醒改软提醒队列：不再走 `followup` 用户消息排队；改为每会话去重、限量的插件队列；空闲时立即用原生 `steer` 送达，忙碌时在 `agent/turn-stopping` 用原生 `steer` 逐条送达（一次一条），失败保留重试，成功才推进提醒游标。
- 阶段收尾告知：正常完成/部分完成/异常停止/跳过、用户提前收尾或终止时，向该阶段全体成员各发一条「阶段收尾」通知（阶段名/结果/阶段纪要原文/后续状态），以原生 steer 注入而非 `followup`；若同时开启下游阶段，先发收尾通知再发下游 Agenda，保证同时参加两阶段的成员看到“旧阶段收尾 → 新阶段开始”的正确顺序。
- 运行视图消息队列改为时间倒序、最新消息在最顶部；全部消息弹窗同步最新在上，查看更多提示当前显示最新 50 条。
- 其余会议功能与 0.1.0 相同。

## 0.1.0 — 2026-12-26

首个正式发布。

- 多场大会并发、成员会话独占锁与严格 FIFO 等待队列自动递补；部分成员可先持有锁等待。
- 多阶段 DAG：阶段目标、主持人、成员、时限与特殊要求；阶段 Result（completed / partial / abandoned / failed / blocked）；正常完成自动推进，全部完成自动结算 `minutes.md` 与 `meta.json`。
- 会议工具：`conference_send`、`conference_wait`、`conference_status`、`conference_public`、`conference_complete`；支持 `private`/`public` 消息、指定收件人/数组/`all`/`user`、线程标签 `threadId`。
- 公开池默认关闭；开启后支持 latest / unread / thread / range 四种读取方式、分页与未读游标；可选公开池新增提醒与提醒周期。
- 用户待阅与运行视图发消息：排队/插话投递、答复、已知悉回执。
- 极简 / PTC / 聊天等无会议工具模式的 proxy 回传（发送、插话、主持人收尾）。
- 时限提醒（10% 档、暂停中可补设或修改、不补发旧档）与主持人闲置提醒（5 分钟无活动提醒一次，有活动后重置）；催办插话（180 秒未回应、60 秒冷却、失败最多再试 2 次）。
- 真暂停：暂停期间消息积压不丢、继续后补送，计时、提醒与界面时间条冻结。
- 异常停机恢复：完整检查点缓存与上一份回退、启动恢复、停机时长不计入计时、重建锁与等待队列、恢复检查与重试、全成员答复失败时自动暂停（network_outage）。
- Web 界面：新建大会 / 运行视图 / 往期大会 / 控制台；成员真实状态 running / waiting_approval / waiting_user / idle / done / stale 与等待提示。
- 底账保留期：默认 7 天、底账总量默认上限 200MB 提示；清理 transcript 保留 minutes/meta。
- 默认规范（所有大会自带，随 Conference Summary 发出）：四条，其中第 4 条为「各主会话之间平等对话，不分等级。」；阶段 Summary 与结算纪要均输出默认规范。
- 会话也可以代用户建立大会：主会话可借助宿主已有的工具（如终端 / 脚本 / 文件读取）调用插件自己的大会接口，按结构化配置建立并启动；不需要独立工具，仍受成员/主持人、DAG、时限与会话独占锁约束。
- 大会结束后迟到的 `conference_wait` 返回友好提示，不再抛错。
- 结算纪要：阶段小标题只使用阶段名，不再重复阶段目标；未展开/未完成阶段列表同样以阶段名优先。
- 合并为单一插件包：`dsh-whale-meeting` 同时提供宿主机与 Web 界面，只显示一条插件记录。
- 独立插件：`package.json` 无第三方 `dependencies` / `peerDependencies`，只使用 DSH 宿主自带服务（`tools` / `agents` / `webServer` / `sessionController`）；面向 DSH 0.3.x（在 DSH 0.3.0-rc.5 上验证）。
