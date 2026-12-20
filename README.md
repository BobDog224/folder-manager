# 会话文件 / Session files

**每个对话对应一个真实的工作文件夹。** 对话开始时会在所属工作区下创建该对话的文件夹，并把该对话的工作目录切换到这个文件夹，因此这个对话产生的文件都会直接保存在它自己的文件夹里。右侧边栏的「会话文件」只列出通过 `present` 声明的**最终交付物**，不会列出其他过程文件。

## 打开与使用

- 对话右上角工具栏的 **会话文件** 按钮（图标 + 文字）：点击展开右侧的「会话文件」标签页；收起使用右侧面板自带的收起按钮。
- 也可以在右侧面板的起始页点击 **会话文件** 卡片。
- 面板顶部显示本对话的**会话文件夹**；点击 **浏览文件夹** 可在内置文件页中打开它。
- 下方 **最终交付物** 区域每行一个最终文件：显示文件名、说明、大小、交付时间和原工作区相对路径。点击一行会在右侧面板中打开实际文件。

## 文件夹如何工作

- 工作区里的多个对话各自拥有一个文件夹，直接位于工作区下，按**对话创建时的本地日期时间**命名：`<工作区>/<YYYY-MM-DD_HH-mm-ss>/`，例如 `D:\Codes\draft\2026-12-20_17-38-43\`。日期在前、时间在后，方便按日期查找；秒数用来区分同一分钟内创建的多个对话；改标题不会改名。不同对话互不混合。
- 新建对话时自动创建该文件夹，并在对话开始第一轮之前把它的**工作目录**设置成这个文件夹。之后对话里的相对路径写入、脚本生成的产物都会直接落在这个文件夹内。
- 已经存在的对话也会补建各自的文件夹（同样按创建日期时间命名，初始为空）；已有工作区文件保持原位，**不会移动或删除**。旧对话下一次恢复（或 DSH 重启后恢复）时，它的工作目录会切换到自己的文件夹，后续产生的新文件就进入该文件夹。
- 切换目录、内容整理交给对话自己的工作目录完成；本插件不做复制归档，不生成 `manifest.json`，也不会把文件从你的工作区搬走。
- 子智能体（subagent）不单独建文件夹；它们沿用所属根对话的工作目录，因此其产出会进入根对话的文件夹。
- 工作目录只决定**相对路径**的落点；如果工具被明确要求写入文件夹之外的绝对路径，那些文件仍会留在你指定的位置。

## 最终交付物

- 右侧边栏只读取会话日志中的 `deliverables/presented`（即 `present` 工具成功声明的最终文件）；普通写入、编辑、脚本输出和其他过程文件只留在会话文件夹里，不会出现在侧边栏列表中。
- 面板打开期间约每 2.5 秒刷新一次；`present` 后新的最终文件会自动出现。
- 历史声明仍会显示对应文件；如果文件已被删除或移走，条目保留但无法打开。
- 面板暂不提供删除或清空操作；需要清理时直接处理会话文件夹里的文件即可。

## 安装

要求 DSH `^0.3.0-rc.4`，无额外 npm 依赖。

1. 克隆本仓库：`git clone https://github.com/BobDog224/folder-manager.git`。
2. 把仓库目录作为本地插件（profile bundle）安装到 DSH：
   - 桌面端：在 DSH 的插件管理中使用本地插件安装入口，选择本仓库目录；
   - CLI（例如 `web` profile）：`dsh plugin --profile web add link:/absolute/path/to/folder-manager`。`desktop` profile 由桌面应用管理，CLI 不能直接修改。
3. 刷新或重启 DSH。每创建一个对话，就会在它所属的工作区下创建对应的文件夹；对话产生的文件会直接保存在里面。
4. 在对话中使用 `present` 声明最终交付物，它们会在右侧「会话文件」面板中列出。

## English

**Each conversation gets its own real working folder.** When a conversation starts, the plugin creates a folder named by its local creation date and time—`<workspace>/<YYYY-MM-DD_HH-mm-ss>/`, for example `D:\Codes\draft\2026-12-20_17-38-43\`—under its workspace and switches that conversation's working directory to it, so everything the conversation produces is written directly into its own folder. The right-sidebar **Session files** tab lists only the **final deliverables** declared through `present`; other work files stay in the folder without being listed.

- A new conversation creates its folder automatically and uses it as its working directory before the first turn. Existing conversations also get their own (initially empty) folders; existing workspace files are left exactly where they are and are never moved. An existing conversation switches into its folder when it is next resumed (or after a DSH restart).
- Subagents do not get separate folders; they use their root conversation's working directory, so their outputs land in the root conversation's folder.
- The working directory controls relative paths. Files explicitly written to an absolute path outside the folder remain there.
- The sidebar lists only `deliverables/presented` files from the Session log; intermediate files and other outputs are not listed. Clicking a row opens the real file. No archive copies or `manifest.json` are created, and no files are moved out of your workspace.

Requires DSH `^0.3.0-rc.4` and no extra npm dependencies. Clone this repository, add the checked-out directory as a local profile bundle (desktop: Plugins → local plugin install; CLI: `dsh plugin --profile web add link:/absolute/path/to/folder-manager`), then refresh or restart DSH.
