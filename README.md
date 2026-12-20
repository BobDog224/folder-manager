# 会话文件 / Session files

为每个对话维护一个**单独的会话文件夹**：这个对话产生的文件都归档到该文件夹；右侧边栏只列出通过 `present` 声明的**最终交付物**。归档只复制，不修改或移动原文件。

## 打开与使用

- 对话右上角工具栏的 **会话文件** 按钮（图标 + 文字）：点击展开右侧的「会话文件」标签页；收起使用右侧面板自带的收起按钮。
- 也可以在右侧面板的起始页点击 **会话文件** 卡片。
- 面板顶部显示本对话的**会话文件夹**与已归档的文件总数；点击 **浏览文件夹** 可在内置文件页中打开它。
- 下方 **最终交付物** 区域每行一个最终文件：显示文件名、说明、大小、交付时间与原工作区相对路径。点击一行会在右侧面板打开它的归档副本。

## 归档规则

- 每个对话对应 `<当前工作区>/.dsh/session-files/<sessionId>/`，不同对话互不混合。新对话创建时就会建立自己的文件夹（即使还没有产出）；插件启用时也会为当前活动的对话补建。
- **会话文件夹保存全部已记录的产出**：本对话（含其子智能体）通过成功的 `write`、`edit`、`str_replace_editor` 以及 `apply_patch` 写入或修改的文件，以及通过 `present` 声明的最终交付物；同一路径同时是最终交付物时只保留一条。侧边栏的 **最终交付物** 只展示 `present` 声明的那部分，其他产出和过程文件不会出现在列表里。
- 归档范围以 DSH 的产出记录和交付记录为准。**完全由 shell / 脚本生成、既没有经过上述写入工具也没有被 `present` 的文件**（例如缓存、纯命令生成的构建中间物）不会自动纳入；需要保留时请让会话用写入工具保存或将其 `present`。
- 文件会复制到会话文件夹的 `files/` 下；位于工作区内的文件保留相对目录结构，例如 `docs/report.docx` → `files/docs/report.docx`；工作区外的文件放在 `files/_external/<hash>-<name>`。历史上的相对路径按该会话的工作区解析。
- `present` 成功后 Host 会立即归档；每轮对话结束时（`turn/end`）也会刷新文件夹，子智能体在自己的轮次结束时将其产出并入所属根对话的文件夹。面板打开和刷新时同样会从日志补建。
- 插件启用或重新加载时会在后台扫描已存的历史会话（包括其他工作区）：**每个根对话都会建立自己的文件夹**，有产出或最终交付物的归档所有可读取的现有文件，暂时没有任何产出的也会得到空文件夹和空清单；子智能体会话并入其根对话，不单独建文件夹。旧版只含最终交付物的清单会自动升级为完整清单。
- 历史上已被删除、且不是最终交付物的中间文件无法从磁盘恢复；已有的归档副本和仍然存在的产出会保留。旧日志中的最终交付物若源文件已丢失且没有副本，会在面板中给出一条警告。
- 原文件的大小或修改时间变化后，下一次归档会原子替换对应副本；原文件之后被删除时，已有的归档副本仍会保留。复制失败会给出警告；缺失的非最终产出会被跳过（不提示为交付物错误）。
- 文件夹里另有 `manifest.json` 记录完整归档清单（不显示在最终交付物列表中）。归档副本不会修改或移走原文件。

## 数据与限制

- 刷新间隔：右侧面板打开期间约每 2.5 秒读取一次；`present` 和 `turn/end` 事件会即时触发归档，同一对话的请求在 Host 上串行执行。
- 目前不在面板中提供删除归档或永久清空列表的操作。直接删除 `.dsh/session-files/<sessionId>/` 只清掉副本；会话日志与工作区原文件仍在，下次归档时会重新建立副本并重建清单。
- 如果在会话中切换工作目录，后续归档会使用新的当前工作目录，旧目录下的副本不会自动迁移。
- 归档副本是独立文件，会占用额外的磁盘空间；图标使用主题 token，无第三方资源。
- 会话需要具有工作区目录才能建立文件夹；日志不可读的会话没有可归档内容，但仍会建立空文件夹。只有带有独立子智能体身份（subagent）的会话不单独建文件夹，而是并入其根对话。

## 安装

要求 DSH `^0.3.0-rc.4`，无额外 npm 依赖。

1. 克隆本仓库：`git clone https://github.com/BobDog224/folder-manager.git`。
2. 把仓库目录作为本地插件（profile bundle）安装到 DSH：
   - 桌面端：在 DSH 的插件管理中使用本地插件安装入口，选择本仓库目录；
   - CLI（例如 `web` profile）：`dsh plugin --profile web add link:/absolute/path/to/folder-manager`。`desktop` profile 由桌面应用管理，CLI 不能直接修改。
3. 刷新或重启 DSH，打开任意对话，点击右上角工具栏的 **会话文件** 按钮。
4. 在一个对话中写入或 `present` 文件；文件会归档到会话文件夹。`present` 声明的最终文件会在下一次面板轮询（约 2.5 秒内）出现在侧边栏。

## English

Each conversation owns a folder at `<workspace>/.dsh/session-files/<sessionId>/` (created for new conversations even before anything is produced, and backfilled for every existing root conversation), and a dedicated tab of the right sidebar lists only its **final deliverables** (open it from the **Session files** button in the conversation header or the card on the right sidebar's start page).

The folder archives **every recorded output of that conversation**: files created or modified through successful `write`, `edit`, and `str_replace_editor` calls, `apply_patch` targets (including subagent Sessions rolled into their root conversation), plus files declared through `present`. Only the `present`ed files appear in the sidebar's Final deliverables list; other outputs and intermediate files stay in the folder and are not listed. Files generated solely by shell/scripts without a write/edit/apply_patch call or a `present` declaration are outside DSH's produced-file records and are not archived automatically.

Archived copies live under `files/`, keeping workspace-relative paths; files outside the workspace go to `files/_external/<hash>-<name>`. Historical relative declarations resolve against the Session's workspace. A successful `present` and every `turn/end` refresh the folder, and opening the panel backfills from the log. On enable/reload the plugin backfills existing conversations across workspaces, including subagent outputs, and upgrades the earlier final-only manifests; intermediate files already deleted from disk cannot be recovered. Changes to a source replace its copy atomically; a missing final source without any copy surfaces as a warning. Originals remain untouched. `manifest.json` records the full archive. The panel currently offers no delete/clear action: removing the session folder only clears copies, which are rebuilt from the log and workspace originals at the next archive.
