# 更新日志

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
