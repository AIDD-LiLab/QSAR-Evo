export const strings = {
  traceRequired: ['研究留痕始终开启', 'Research Trace is always on'],
  traceRequiredHint: ['原始研究留痕和 Recorder 自动整理都必须运行。研究开始前请配置下方的独立 API 和模型；存储或整理失败会暂停研究。', 'Both source capture and automatic Recorder organization are required. Configure the independent API and model below before research. Storage or recording failure pauses research.'],
  recorderRequired: ['Recorder 必需', 'Recorder is required'],
  recorderRequiredHint: ['Recorder 始终自动运行，没有关闭开关。每个主对话回合结束后整理剩余活动，下一回合等待完成；可独立配置模型和 API。', 'Recorder always runs and cannot be turned off. Every lead-agent turn ends by organizing its remaining activity; the next turn waits for completion. Configure its own model and API below.'],
  recorderConfigureHint: ['开始研究前，请先在设置中配置必需的 Recorder API、认证方式和模型。', 'Configure the required Recorder API, authentication and model in Settings before research.'],
  recorderConfigureAccountHint: ['开始研究前，请先在“模型与偏好”里登录并启用 OpenAI 账号；Recorder 会直接使用它。', 'Before research, sign in with and enable your OpenAI account under Models & preferences; the Recorder uses it directly.'],
  recorderAccountOn: ['Recorder 正在使用你的 OpenAI 账号，不需要单独的 API。', 'The Recorder is using your OpenAI account, so it needs no API of its own.'],
  recorderAccountOff: ['已选择 OpenAI 账号，但尚未登录并启用。请到“模型与偏好”完成登录，Recorder 才能工作。', 'The OpenAI account is selected but not signed in and enabled. Finish signing in under Models & preferences so the Recorder can work.'],
  recorderAccountModel: ['Recorder 模型（OpenAI 账号）', 'Recorder model (OpenAI account)'],
  recorderFailureHint: ['Recorder 尚未完成整理，研究已暂停。请检查连接或存储并重试失败批次；自动迭代需要重新确认启动。', 'Research is paused because Recorder could not complete memory organization. Check its connection or storage and retry the failed batch. Confirm a new start for automatic iteration.'],
  recorderAuthMode: ['认证方式', 'Authentication'],
  recorderApiKeyAuth: ['使用 API Key', 'API key'],
  recorderNoAuth: ['无需认证（例如本机服务）', 'No authentication (for example, a local service)'],
  traceBlocked: ['研究已暂停：必需的研究留痕暂时无法保存。请检查项目存储，修复后重新发送请求；自动迭代需要重新确认启动。', 'Research paused: required Research Trace could not save evidence. Check project storage, then send a new request. Confirm a new start to resume automatic iteration.'],
  modelConnectionNeeded: ['先配置模型连接', 'Configure the model connection first'],
  modelConnectionMissingKey: ['当前所选模型还没有 API Key，研究请求尚未发送。聊天栏里显示模型名称，并不代表已经连接。', 'The selected model has no API key, so the research request has not been sent. A model name in the chat does not mean it is connected.'],
  modelConnectionUnavailable: ['暂时无法确认当前模型的连接配置。研究请求尚未发送，请到模型设置检查后重试。', 'The selected model configuration could not be checked. The research request has not been sent. Review Models in Settings and try again.'],
  modelConnectionHelp: ['请向模型服务提供方或实验室管理员获取 API 地址、API Key 和模型名称。保存配置后，在研究对话选择对应模型。保存配置只代表信息已填写，实际连通和额度以发送结果为准。', 'Ask your model service provider or laboratory administrator for the API address, API key and model name. Save them in Settings, then select that model in research chat. Saved configuration does not confirm connectivity or available credit.'],
  modelConnectionOpenSettings: ['打开模型设置', 'Open model settings'],
  "chatAutomationTitle": ["让 QSAR 模型持续改进", "Improve your QSAR models"],
  "chatAutomationDescription": ["确认目标和限制后，自动完成多轮实验与独立评价。", "Confirm a goal and limits, then run experiments and independent evaluations automatically."],
  "researchMode": ["研究方式", "Research mode"],
  "researchModeDefault": ["新项目默认使用", "Default for new projects"],
  "researchLegacyLibraryTitle": ["之前的组件库清单（已归档，只读）", "Earlier component list (archived, read-only)"],
  "researchLegacyLibraryHint": ["组件库建模模式已移除。这份清单仍保存在项目里，助手不会自动使用；需要时可把有用的内容复制到研究简报。", "The component-library mode was removed. This list stays in the project but the assistant does not use it automatically; copy anything useful into the research brief."],
  "researchGuided": ["引导研究", "Guided research"],
  "researchExpert": ["专业研究", "Expert research"],
  "researchExperienceIntro": ["选择适合你的协作方式。所有方式都保留完整的研究记录、模型结果和设置。", "Choose how you want to work. All modes keep the complete research records, model results and settings."],
  "researchExperienceQuestion": ["你有机器学习或深度学习建模经验吗？", "Do you have experience building machine-learning or deep-learning models?"],
  "researchExperienceNew": ["较少或没有建模经验", "Little or no modeling experience"],
  "researchExperienceExperienced": ["有建模经验", "I have modeling experience"],
  "researchGuidedDescription": ["推荐引导研究：你说明实验目标和数据，研究助手负责建模与有限轮次的自动改进。", "Guided research is recommended: describe your experimental goal and data; the assistant handles modeling and bounded improvement rounds."],
  "researchExpertDescription": ["推荐专业研究：自由指导方案、实现和实验过程，按需开启自动迭代。", "Expert research is recommended: direct proposals, implementation and experiments freely, with optional automatic iteration."],
  "researchModeEditable": ["经验只用于推荐。你可以选择任一方式，也可以在设置或具体项目中修改。", "Experience only informs the recommendation. Choose any mode and change it later in Settings or for an individual project."],
  "researchNoAutomaticRun": ["此处只保存使用偏好，不调用模型或开始计算。新项目会在确认研究范围后开始。", "This saves your preference only. It does not call a model or start computation. Research starts after you confirm the project scope."],
  "researchChooseLater": ["稍后选择", "Choose later"],
  "researchPreferencesSaved": ["研究方式偏好已保存，已有项目保持原方式", "Research preference saved; existing projects keep their current mode"],
  "researchPreferencesHint": ["选择新项目的默认协作方式。已有项目可以在项目设置中单独修改。", "Choose the default collaboration mode for new projects. Change existing projects individually in Project settings."],
  "researchChooseMode": ["选择研究方式", "Choose research mode"],
  "researchProjectSettings": ["项目设置", "Project settings"],
  "researchProjectChanged": ["当前项目已切换，研究请求未发送。请在目标项目重新确认。", "The project changed, so the research request was not sent. Confirm it again in the intended project."],
  "researchSessionRequired": ["请先在这个项目中打开一个研究对话，再确认开始。此处不会自动调用模型。", "Open a research conversation in this project before confirming a run. This step does not call a model."],
  "researchMainConversationRequired": ["请返回项目主对话再开始研究。当前是研究助手的子对话。", "Return to the project's main conversation before starting research. You are currently viewing a specialist's conversation."],
  "researchOpenChat": ["打开研究对话", "Open research chat"],
  "researchChatDraftExists": ["对话输入框里已有未发送内容，已保留。请先处理这条草稿，再重新确认研究。", "There is an unsent draft in the chat input; it has been preserved. Handle that draft before confirming research again."],
  "researchBriefIntro": ["用实验室里的语言说明目标，不需要选择模型结构或训练参数。不确定的内容可以先留空，研究助手会先帮助澄清。", "Describe the study in laboratory terms. You do not need to choose architectures or training parameters. Leave uncertain details blank; the assistant will clarify them first."],
  "researchGoal": ["研究目标", "Study goal"],
  "researchGoalHint": ["想预测什么，结果将帮助你做什么实验决策？", "What should be predicted, and what experimental decision will it support?"],
  "researchData": ["数据表位置", "Data table location"],
  "researchDataHint": ["填写本机数据文件路径；尚未准备好可先留空。", "Enter a local data-file path; leave blank if the data is not ready yet."],
  "researchEndpoint": ["预测读数", "Measured endpoint"],
  "researchEndpointHint": ["例如溶解度、IC50、抑制率或是否有活性。", "For example, solubility, IC50, inhibition, or whether a compound is active."],
  "researchTargetColumn": ["读数所在列", "Readout column"],
  "researchTargetColumnHint": ["数据表里的列名；尚不清楚可先留空。", "The column name in your data table; leave blank if you are unsure."],
  "researchMeasurement": ["单位与实验背景", "Units and assay context"],
  "researchMeasurementHint": ["读数单位、测定体系、批次或重复测量；类别标签请说明活性定义。", "Readout units, assay system, batches or replicate measurements; for class labels, explain what active means."],
  "researchUse": ["准备用于哪些样品", "Intended prediction setting"],
  "researchUseHint": ["同系列新分子、新骨架、之后的实验批次，还是不同测定条件？", "New molecules in the same series, new scaffolds, future assay batches, or different measurement conditions?"],
  "researchReadoutType": ["读数类型", "Readout type"],
  "researchUnknown": ["还不确定，先帮助我澄清", "Not sure yet; help me clarify"],
  "researchContinuous": ["连续数值", "Continuous values"],
  "researchBinary": ["两种类别（如活性／无活性）", "Two classes (such as active / inactive)"],
  "researchTaskHint": ["这是读数的实际形式，不是模型选择；多类别或混合数据可先选“不确定”。", "This describes the observed readout, not a model choice. For multiple classes or mixed data, choose Not sure yet."],
  "researchMetricsAdvanced": ["评估指标（可修改）", "Evaluation metrics (editable)"],
  "researchMetricsSuggested": ["下方根据读数类型建议指标；无需选择建模方法。已有项目的指标不会因切换方式自动改变。", "Metrics below are suggested from the readout type; no modeling method needs to be chosen. Switching modes does not change an existing project's metrics."],
  "researchMetricsUnknown": ["先确认读数含义，再确定评估指标。此时可保存项目并请助手澄清，不会启动自动训练。", "Clarify the readout before choosing metrics. You can save the project and ask for clarification; automatic training will not start yet."],
  "researchModePause": ["保存项目设置会暂停当前自动迭代。保存后请重新确认研究范围再开始。", "Saving project settings pauses automatic iteration. Confirm the revised scope before starting again."],
  "researchEditBrief": ["编辑研究简报", "Edit study brief"],
  "researchNotSpecified": ["待澄清", "To be clarified"],
  "guidedStartIntro": ["确认这次研究的目标、数据和范围。助手会自行选择建模方法，并在限制内逐轮实验与独立评价；需要你决定的实验问题会进入待决策。", "Confirm the goal, data and scope. The assistant chooses modeling methods and runs bounded rounds with independent evaluation. Experimental choices that need your input go to Decisions."],
  "guidedValidationPolicy": ["迭代只使用开发验证数据选择方案，最终测试集留到结束评估。不会因为切换研究方式自动开始计算。", "Iteration selects candidates using development validation data. A final test set is reserved for the final evaluation. Changing research mode does not start computation."],
  "guidedConfirmStart": ["确认并开始研究", "Confirm and start research"],
  "guidedConfirmTitle": ["确认研究范围", "Confirm study scope"],
  "guidedPromptStart": ["请按已确认的研究范围和运行限制开始引导研究，自行建模、独立评价并逐轮改进，达到停止条件后总结结果。请用实验研究的语言与我交流。", "Please start guided research within the confirmed study scope and run limits. Handle modeling, independent evaluation and improvement rounds, then summarize the results when a stopping condition is reached. Explain your work using experimental research terms."],
  "guidedPromptClarify": ["请先查看已有数据和研究背景，帮我澄清缺少的实验信息与评估指标。此时只澄清，不训练、不启动自动迭代、不登记模型成绩。请用实验研究的语言与我交流。", "Please inspect the available data and study context, then help clarify missing experimental details and evaluation metrics. This is clarification only: do not train, start automatic iteration, or record model scores. Explain your work using experimental research terms."],
  "guidedPromptUnknowns": ["不确定的读数含义、单位和实验条件请直接问我，不要自行假设。", "Ask me about unclear readout meanings, units and experimental conditions rather than assuming them."],
  "guidedPromptValidation": ["用开发验证数据比较和改进方案；最终测试数据留到方案确定后，经我单独确认再评价。需要我决定的实验问题请放入待决策，关键问题未解决时暂停。", "Compare and improve candidates using development validation data. Reserve final test data for a separate assessment after model selection and my confirmation. Put experimental choices that need my input in Decisions, and pause when an essential question remains unresolved."],
  "guidedMetricHigher": ["越高越好", "higher is better"],
  "guidedMetricLower": ["越低越好", "lower is better"],
  "guidedClarifyFirst": ["研究简报或指标尚不完整。先让助手核对数据和澄清实验问题，不开始训练或自动迭代。", "The study brief or metrics are incomplete. First ask the assistant to inspect the context and clarify scientific questions, without training or automatic iteration."],
  "guidedClarifyAction": ["先澄清研究问题", "Clarify the study first"],
  "guidedClarifySent": ["澄清请求已发送，自动迭代保持关闭", "Clarification request sent; automatic iteration remains off"],
  "guidedClarifyFallback": ["无法确认澄清请求已发送。请检查对话后重试；自动迭代保持关闭。", "The clarification request could not be confirmed as sent. Check the chat and try again; automatic iteration remains off."],
  "suggestedRmseDefinition": ["连续读数预测误差，较大误差权重更高。使用开发验证数据比较方案，最终测试单独保留。", "Root mean squared prediction error for continuous readouts; larger errors have greater weight. Compare candidates on development validation, retaining a separate final test set."],
  "suggestedMaeDefinition": ["连续读数预测的平均绝对误差，按约定的读数尺度报告。", "Mean absolute prediction error for continuous readouts, reported on the agreed readout scale."],
  "suggestedRocDefinition": ["二元读数的区分能力；评价前确认阳性类别与划分。", "Binary discrimination; confirm the positive class and evaluation split before evaluation."],
  "suggestedPrDefinition": ["二元读数中阳性检出的精确率—召回率表现；评价前明确阳性定义和具体计算口径。", "Precision-recall performance for positive examples; confirm the positive class and exact calculation convention before evaluation."],
  "zRetry": ["重试", "Retry"],
  "zPythonPath": ["Python 路径（可选）", "Python path (optional)"],
  "zPythonPathHint": ["如果你的 Python 不在常见位置，可填完整路径，例如 C:\\Python312\\python.exe。", "If your Python is somewhere unusual, enter its full path, for example C:\\Python312\\python.exe."],
  "zChecking": ["正在检测 Python…", "Checking for Python…"],
  "installZotero": ["安装 Zotero MCP（可选）", "Install Zotero MCP (optional)"],
  "useExistingZotero": ["使用本机已安装的 zotero-mcp", "Use the zotero-mcp already on this computer"],
  "manualZotero": ["手动配置", "Configure manually"],
  "uninstallZotero": ["卸载", "Remove"],
  "zoteroInstallTitle": ["安装 Zotero MCP", "Install Zotero MCP"],
  "zoteroInstallIntro": ["Zotero MCP 是第三方开源项目，让研究助手检索你的 Zotero 文献库。QSAR-Evo 不内置、不分发它：点击安装后，由你的电脑从 PyPI 下载。", "Zotero MCP is a third-party open-source project that lets the research assistant search your Zotero library. QSAR-Evo does not bundle or distribute it: after you choose Install, your computer downloads it from PyPI."],
  "zProject": ["项目", "Project"],
  "zVersion": ["版本", "Version"],
  "zVersionValue": ["{0}（固定版本；安装前校验该安装包的 SHA-256）", "{0} (fixed release; this package's SHA-256 is checked before installing)"],
  "zLicense": ["许可证", "License"],
  "zWhere": ["安装位置", "Location"],
  "zWhereValue": ["应用数据目录内的独立虚拟环境，不改动系统 Python", "A private virtual environment inside the application data folder; your system Python is not changed"],
  "zPython": ["需要", "Needs"],
  "zPythonFound": ["已找到 Python {0}", "Python {0} found"],
  "zPythonMissing": ["未找到 Python {0} 或更高版本。请先安装 Python，再回来安装。", "Python {0} or newer was not found. Install Python first, then come back."],
  "zDownload": ["下载", "Download"],
  "zDownloadValue": ["主程序约 {0} KB，加上它声明的依赖（只用预编译包），都来自 PyPI。依赖由 pip 在安装时解析，未逐个锁定哈希；它们各有各的许可证，由 pip 安装并保留。", "About {0} KB for the program plus the dependencies it declares (prebuilt packages only), all from PyPI. Dependencies are resolved by pip at install time and are not hash-pinned one by one; they carry their own licenses, installed and kept by pip."],
  "zAccess": ["权限", "Access"],
  "zAccessValue": ["它以你的身份在本机运行，通过 Zotero 本地接口读取你的文献库；其中部分工具（如 scite）会把文献的 DOI 发送到第三方服务。会修改文献库的工具不会交给研究助手；语义检索等可选的大型组件不会安装。可随时在此处卸载。", "It runs on this computer as you and reads your library through Zotero's local interface; some of its tools (such as scite) send DOIs to a third-party service. Tools that change your library are not given to the research assistant, and optional heavy components such as semantic search are not installed. You can remove it here at any time."],
  "zLicenseLink": ["查看许可证", "View license"],
  "zProjectLink": ["项目主页", "Project page"],
  "zConsent": ["我已阅读以上信息，同意在本机下载并安装该第三方软件。", "I have read the above and agree to download and install this third-party software on this computer."],
  "zConsentRequired": ["请先勾选同意。", "Please tick the box to agree first."],
  "zInstallButton": ["安装", "Install"],
  "zNotice": ["Zotero MCP 与 QSAR-Evo 无隶属关系；Zotero 是 Corporation for Digital Scholarship 的商标。", "Zotero MCP is not affiliated with QSAR-Evo; Zotero is a trademark of the Corporation for Digital Scholarship."],
  "zInstalling": ["正在安装，请保持此窗口打开。", "Installing. Keep this window open."],
  "zStep_python": ["查找 Python", "Find Python"],
  "zStep_venv": ["创建独立环境", "Create a private environment"],
  "zStep_download": ["下载安装包", "Download the package"],
  "zStep_verify": ["校验 SHA-256", "Verify the SHA-256"],
  "zStep_install": ["安装包和依赖", "Install the package and dependencies"],
  "zStep_check": ["检查命令", "Check the command"],
  "zStep_configure": ["保存为 MCP 服务", "Save it as an MCP server"],
  "zStep_done": ["完成", "Done"],
  "zDone": ["已安装并保存为 MCP 服务 zotero。重启应用后生效；使用前请打开 Zotero 并允许其他应用访问。", "Installed and saved as the zotero MCP server. It takes effect after a restart; open Zotero and allow other applications to communicate with it before use."],
  "zFailed": ["安装失败，没有留下半成品。", "The installation failed and nothing half-installed was left behind."],
  "zUninstallTitle": ["卸载 Zotero MCP", "Remove Zotero MCP"],
  "zUninstallBody": ["将删除应用数据目录中的这份安装，并移除指向它的 zotero MCP 服务。你自己安装的 zotero-mcp 不受影响。重启后生效。", "This deletes the copy in the application data folder and the zotero MCP server that points to it. A zotero-mcp you installed yourself is not affected. Takes effect after a restart."],
  "zUninstallConfirm": ["卸载", "Remove"],
  "zUninstalled": ["已卸载，重启后生效", "Removed; takes effect after a restart"],
  "zManagedInstalled": ["已安装 v{0}（由 QSAR-Evo 管理）。", "Installed v{0} (managed by QSAR-Evo)."],
  "zExistingFound": ["已在本机找到 zotero-mcp：{0}。", "Found zotero-mcp on this computer: {0}."],
  "zIncomplete": ["上次安装没有完成，可以重新安装。", "The last installation did not finish; you can install again."],
  "pendingReviewState": ["待审核", "Pending review"],
  "artifacts": ["产物与文件", "Artifacts and files"],
  "artifactsHint": ["记录登记的输入与输出文件。同一文件在某条记录中是输出、在之后的记录中是输入时，两条记录会自动关联。", "Input and output files this record registered. When one record produced a file and a later record used it, the two records are linked automatically."],
  "artifactOutput": ["输出", "Output"],
  "artifactInput": ["输入", "Input"],
  "artifactDeclared": ["仅声明", "Declared only"],
  "artifactFingerprinted": ["已核对文件", "File checked"],
  "artifactCreatedBy": ["使用的文件来自", "Files used here were created by"],
  "artifactUsedBy": ["产出的文件被使用于", "Files created here were used by"],
  "artifactChanged": ["文件内容已变化", "File content changed"],
  "artifactLegend": ["产物：创建 → 使用", "Artifact: created → used"],
  "artifactLinks": ["条产物关联", "artifact links"],
  "addZotero": ["添加 Zotero 文献库", "Add Zotero library"],
  "zoteroHint": ["研究助手的 IDEA 会优先检索你的 Zotero 文献库。需先安装 zotero-mcp，并在 Zotero 中开启“允许其他应用访问”；保存后重启生效，不会自动安装或启动。", "The IDEA specialist searches your Zotero library first. Install zotero-mcp and enable Zotero's \"allow other applications\" option; saving applies after a restart and nothing is installed or started automatically."],
  "literatureTitle": ["文献检索", "Literature access"],
  "literatureDescription": ["研究助手检索文献时实际能用的来源。状态在打开本页时检测。", "The sources the research assistant can really use to look up literature, checked when this page opens."],
  "zoteroLibrary": ["Zotero 文献库", "Zotero library"],
  "zoteroToolsDetail": ["{0} 个工具，其中 {1} 个会修改文献库的工具不会交给研究助手", "{0} tools; the {1} that change your library are never given to the research assistant"],
  "zoteroSavedRestart": ["已保存，重启应用后连接", "Saved; connects after a restart"],
  "zoteroApiReachable": ["Zotero 本地接口可访问", "Zotero local API is reachable"],
  "zoteroApiUnreachable": ["Zotero 本地接口无响应：请先打开 Zotero，并在设置 → 高级中允许其他应用访问", "Zotero local API is not responding: open Zotero and allow other applications in Settings → Advanced"],
  "zoteroSetup": ["尚未连接。可以一键安装（可选），或使用本机已有的 zotero-mcp；保存后重启应用生效。", "Not connected. You can install it with one click (optional) or use a zotero-mcp already on this computer; it takes effect after a restart."],
  "webSearch": ["网络搜索", "Web search"],
  "webSearchReady": ["可用", "Ready"],
  "webSearchNeedsKey": ["缺少密钥", "Key missing"],
  "webSearchUnknown": ["未知", "Unknown"],
  "webSearchReadyDetail": ["使用你的搜索 API 联网搜索，只返回摘要与链接；每次搜索是一次模型调用，按 token 计入你的搜索服务账单。", "Uses your search API and returns snippets and links. Each search is a model call billed in tokens to your search service account."],
  "webFetch": ["网页读取", "Web page fetch"],
  "webFetchOn": ["已启用", "On"],
  "webFetchOff": ["未启用", "Off"],
  "webFetchDetail": ["让研究助手读取公开网页和公开文献接口的文本，免费、无需密钥。本机、内网和其他非公开地址会被拒绝。", "Lets the research assistants read public web pages and public literature APIs as text, free and without a key. Local, private and internal addresses are refused."],
  "webSearchOpenAiDetail": ["通过已登录的 OpenAI 账号联网搜索，只返回摘要与链接，计入账号的订阅额度，无需搜索 API Key。是否可用取决于账号和套餐，不可用时会说明原因。", "Searches through the signed-in OpenAI account and returns snippets and links; it counts against the account's plan and needs no search API key. Availability depends on the account and plan, and a refusal is reported with its reason."],
  "webSearchOpenAiLogin": ["已选择 OpenAI 账号，但尚未登录并启用；请在“设置 → 模型与偏好”完成，或改选 API 并填写搜索 API Key。", "The OpenAI account is chosen but not signed in and enabled yet. Finish that under Settings → Models & preferences, or choose API there and enter a search API key."],
  "webSearchNeedsAccount": ["需要登录", "Sign-in needed"],
  "webSearchKeyDetail": ["联网搜索需要先在“设置 → 模型与偏好”的 API 连接里填写搜索 API Key；它与研究对话所用模型无关。", "Web search needs a search API key entered under Settings → Models & preferences, in the API connection; it does not depend on the chat model."],
  "editServer": ["查看配置", "View settings"],
  "reviewFilterAll": ["全部", "All"],
  "reviewFilterPending": ["待审核", "Pending review"],
  "reviewFilterReviewed": ["已审核", "Reviewed"],
  "pendingReviewCaption": ["{0} 条待审核", "{0} pending review"],
  "recorderTriggerHint": ["子研究员回合结束及后台每 20 秒按阈值检查；主对话每个回合结束时必须整理全部剩余事件，不受最低条数限制。", "Specialist turn ends and background checks every 20 seconds apply these thresholds. Every lead-agent turn must organize its entire remainder, even below the event threshold."],
  "zoteroConnected": ["Zotero 已连接（{0} 个工具）", "Zotero connected ({0} tools)"],
  "zoteroNotConnected": ["Zotero 未连接", "Zotero not connected"],
  "recorderSession": ["整理会话", "Recorder session"],
  "viewSession": ["查看会话", "View session"],
  "researchArtifacts": ["研究文件", "Research files"],
  "technicalEvents": ["系统运行记录（展开查看）", "Runtime details (expand to view)"],
  "createProject": ["新建项目", "New project"],
  "projectName": ["项目名称", "Project name"],
  "projectMetrics": ["项目指标", "Project metrics"],
  "projectMetric": ["评估指标", "Evaluation metric"],
  "metricName": ["指标名称", "Metric name"],
  "metricDirection": ["优化方向", "Improvement direction"],
  "metricChooseDirection": ["选择方向", "Choose a direction"],
  "metricUnit": ["单位或量纲（可选）", "Unit or scale (optional)"],
  "metricDefinition": ["定义与计算口径（可选）", "Definition and calculation (optional)"],
  "addMetric": ["添加指标", "Add metric"],
  "removeMetric": ["移除此指标", "Remove metric"],
  "oneMetricRequired": ["请至少定义一个评估指标。", "Define at least one evaluation metric."],
  "projectMetricsHint": ["自己定义要关注的指标。它们会作为项目长期记忆，供后续对话、实验和性能比较读取。", "Define the metrics you care about. They remain in project memory for future conversations, experiments and performance comparisons."],
  "metricChangeHint": ["修改只用于之后记录的结果；已有性能点保留当时的指标定义。", "Changes apply to future results. Existing performance points keep their original definitions."],
  "projectFolderOptional": ["使用已有数据目录（可选）", "Use an existing data folder (optional)"],
  "projectFolderHint": ["留空会自动创建项目文件夹。也可以填写本机已有目录的完整路径。", "Leave blank to create a project folder automatically, or enter an existing folder’s full path."],
  "projectSettingsSaved": ["项目指标已保存到长期记忆", "Project metrics saved to long-term memory"],
  "projectCreatedConnectFailed": ["项目已创建，但对话连接暂时失败。重试会连接同一项目。", "The project was created, but chat could not connect yet. Retry reconnects the same project."],
  "chatChooseProject": ["先选择一个研究项目", "Choose a research project first"],
  "chatChooseProjectHint": ["从上方选择已有项目，或创建新项目。每个项目分别保存对话、研究记录和评估指标。", "Choose an existing project above or create one. Each project keeps its own conversations, research records and evaluation metrics."],
  "chatUnavailableHint": ["项目目录暂时不可用。重新连接后继续对话；已有研究记录仍可查看。", "The project folder is unavailable. Reconnect to continue chatting; existing research records remain readable."],
  "pluginSaved": [
    "本地插件已保存，重启桌面应用后生效",
    "Local plugin saved; restart the desktop app to apply"
  ],
  "pluginRemoved": [
    "本地插件已移除，重启后生效",
    "Local plugin removed; restart to apply"
  ],
  "pluginRemoveTitle": [
    "移除本地插件",
    "Remove local plugin"
  ],
  "skip": [
    "跳至内容",
    "Skip to content"
  ],
  "workspace": [
    "QSAR 研究空间",
    "QSAR workspace"
  ],
  "brandDescriptor": [
    "多智能体研究",
    "Multi-agent research"
  ],
  "localDesktop": [
    "本地桌面",
    "Local desktop"
  ],
  "powered": [
    "连接数据、模型与研究积累",
    "Connect data, models and research knowledge"
  ],
  "currentProject": [
    "当前研究项目",
    "Current project"
  ],
  "connectProject": [
    "打开项目",
    "Open project"
  ],
  "language": [
    "界面语言",
    "Interface language"
  ],
  "refresh": [
    "刷新",
    "Refresh"
  ],
  "close": [
    "关闭",
    "Close"
  ],
  "overview": [
    "概览",
    "Overview"
  ],
  "harness": [
    "研究对话",
    "Research chat"
  ],
  "records": [
    "研究记录",
    "Research memory"
  ],
  "agents": [
    "多 Agent",
    "Agents"
  ],
  "nodeQuestion": ["问题", "Question"],
  "nodeFinding": ["发现", "Finding"],
  "nodeDecision": ["决策", "Decision"],
  "nodeRationale": ["依据", "Rationale"],
  "nodeDetails": ["补充细节（可选）", "Details (optional)"],
  "nodeQuestionHint": ["这条记录回答什么具体问题？", "What specific question does this record address?"],
  "nodeFindingHint": ["观察到什么、数值和它们的来源；至少填写“发现”或“补充细节”。", "What was observed, with the values and where they come from. Fill in Finding or Details at least."],
  "nodeDecisionHint": ["决定了什么，或下一步做什么；还没决定就写“尚未决定”。", "What was decided or what happens next; write \"none yet\" if nothing is decided."],
  "nodeRationaleHint": ["为什么：依据、推理和局限。", "Why: the evidence, the reasoning and the limits."],
  "nodeDetailsHint": ["放不进上面四项的内容（命令、哈希、长表格）。", "Anything that does not fit the four fields (commands, hashes, long tables)."],
  "outbox": [
    "待决策",
    "Decisions"
  ],
  "knowledge": [
    "先验知识库",
    "Prior knowledge"
  ],
  "recorder": [
    "研究记录整理",
    "Research recording"
  ],
  "extensions": [
    "工具与扩展",
    "Tools & extensions"
  ],
  "harnessTitle": [
    "研究对话 对话",
    "research chat chat"
  ],
  "harnessSubtitle": [
    "模型、工具与协作，沿用完整 研究对话 工作流",
    "Your complete research chat workflow: models, tools and collaboration"
  ],
  "reloadChat": [
    "重新加载",
    "Reload"
  ],
  "noProject": [
    "选择研究项目",
    "Select a project"
  ],
  "loading": [
    "正在读取研究空间…",
    "Loading your workspace…"
  ],
  "researchDesktop": [
    "RESEARCH DESKTOP",
    "RESEARCH DESKTOP"
  ],
  "overviewTitle": [
    "项目概览",
    "Project overview"
  ],
  "overviewDescription": [
    "查看当前 QSAR 项目的研究记录、证据与待决策事项，串联数据处理、模型比较和验证过程。",
    "Follow the memory, evidence and decisions behind your QSAR project, from data preparation to model comparison and validation."
  ],
  "startResearch": [
    "开始研究对话",
    "Start a research chat"
  ],
  "projectNeeded": [
    "连接你的研究目录",
    "Connect your research folder"
  ],
  "projectNeededDescription": [
    "选择研究目录后，对话、研究记录、性能曲线与待决策事项会自动归入同一项目。",
    "Choose a research folder to align chat, memory, model results and decisions in one project."
  ],
  "projectConnected": [
    "当前目录",
    "Current folder"
  ],
  "memoryCount": [
    "研究记录",
    "MEMORY RECORDS"
  ],
  "memoryCountHint": [
    "可追溯的长期研究积累",
    "Durable, traceable research memory"
  ],
  "reviewedCount": [
    "已人工审核",
    "HUMAN REVIEWED"
  ],
  "reviewedCountHint": [
    "确认或修订后的记录",
    "Confirmed or corrected records"
  ],
  "pendingCount": [
    "等待你决策",
    "AWAITING YOUR INPUT"
  ],
  "pendingCountHint": [
    "常规排队，紧急问题单独标记",
    "Queued normally; urgent items flagged"
  ],
  "eventCount": [
    "近期来源事件",
    "RECENT SOURCE EVENTS"
  ],
  "eventCountHint": [
    "当前项目最近最多 200 条",
    "Up to 200 recent project events"
  ],
  "recentMemory": [
    "最近的研究记录",
    "Recent research memory"
  ],
  "viewAll": [
    "查看全部",
    "View all"
  ],
  "noMemory": [
    "研究记录从这里开始",
    "Your research memory starts here"
  ],
  "noMemoryDescription": [
    "研究对话产生证据后，自动整理可将它们保存为记录。你也可以写下自己的观察。",
    "Once research produces evidence, automatic recording can preserve it as memory. You can also add your own observations."
  ],
  "addRecord": [
    "添加记录",
    "Add a record"
  ],
  "recentEvents": [
    "研究活动",
    "Research activity"
  ],
  "noEvents": [
    "还没有来源事件",
    "No source events yet"
  ],
  "noEventsDescription": [
    "研究对话中的活动将在这里留下可追溯的来源。",
    "Activity from research chat appears here with traceable sources."
  ],
  "noPending": [
    "没有等待处理的决定",
    "Nothing awaiting your decision"
  ],
  "noPendingDescription": [
    "研究过程中需要你判断的问题会集中显示在这里。",
    "Questions that need your judgment will appear here."
  ],
  "recorderStatus": [
    "Recorder 状态",
    "Recorder status"
  ],
  "disabled": [
    "未启用",
    "Disabled"
  ],
  "enabled": [
    "已启用",
    "Enabled"
  ],
  "running": [
    "整理中",
    "Processing"
  ],
  "configured": [
    "已配置",
    "Configured"
  ],
  "notConfigured": [
    "未配置",
    "Not configured"
  ],
  "configure": [
    "设置记录整理",
    "Recording settings"
  ],
  "independent": [
    "独立 API，按批整理",
    "Separate API · batch processing"
  ],
  "confirmed": [
    "已确认",
    "Confirmed"
  ],
  "reviewed": [
    "已确认",
    "Confirmed"
  ],
  "corrected": [
    "已修订",
    "Corrected"
  ],
  "unreviewed": [
    "待审核",
    "Unreviewed"
  ],
  "recordsTitle": [
    "研究记录",
    "Research memory"
  ],
  "recordsDescription": [
    "沿父子关系查看研究脉络，连接假设、实验与发现。点击节点查看详情。",
    "Follow the links between hypotheses, experiments and findings. Open a node to explore its details."
  ],
  "traceGraph": ["关系图", "Trace graph"],
  "recordList": ["列表", "List"],
  "parentNode": ["父节点", "Parent node"],
  "childNodes": ["子节点", "Child nodes"],
  "rootNode": ["无父节点（研究起点）", "No parent (research starting point)"],
  "unavailableParent": ["父节点暂不可用", "Parent node unavailable"],
  "addChildNode": ["添加子节点", "Add child node"],
  "newChapter": [
    "新建章节",
    "New chapter"
  ],
  "all": [
    "全部",
    "All"
  ],
  "pendingReview": [
    "待审核",
    "Needs review"
  ],
  "humanReviewed": [
    "人工审核",
    "Human reviewed"
  ],
  "sourceEvents": [
    "来源事件",
    "Source events"
  ],
  "searchRecords": [
    "搜索标题或内容…",
    "Search titles or content…"
  ],
  "noMatches": [
    "没有匹配的记录",
    "No matching records"
  ],
  "noMatchesDescription": [
    "换一个关键词，或清除筛选后重试。",
    "Try a different search or clear the filter."
  ],
  "uncategorized": [
    "未分章",
    "No chapter"
  ],
  "revision": [
    "修订",
    "Revision"
  ],
  "evidence": [
    "证据与来源",
    "Evidence & sources"
  ],
  "revisionHistory": [
    "修订历史",
    "Revision history"
  ],
  "confirmRecord": [
    "确认这条记录",
    "Confirm this record"
  ],
  "editRecord": [
    "修订记录",
    "Correct record"
  ],
  "reviewedProtection": [
    "人工审核后的记录受保护。后续模型不能直接覆盖；新的发现应另建关联记录。",
    "Human-reviewed memory is protected. Models must add a linked record rather than overwrite it."
  ],
  "noSources": [
    "这条记录没有关联的来源事件。",
    "This record has no linked source events."
  ],
  "manualSource": [
    "手动记录",
    "Manual entry"
  ],
  "sourceUnavailable": [
    "来源事件不在当前可读范围内；来源编号已保留。",
    "Source event unavailable in the current data; its ID is preserved."
  ],
  "originalEvent": [
    "原始事件",
    "Source event"
  ],
  "session": [
    "会话",
    "Session"
  ],
  "role": [
    "角色",
    "Role"
  ],
  "source": [
    "来源",
    "Source"
  ],
  "none": [
    "无",
    "None"
  ],
  "title": [
    "标题",
    "Title"
  ],
  "content": [
    "内容",
    "Content"
  ],
  "chapter": [
    "所属章节",
    "Chapter"
  ],
  "summary": [
    "摘要",
    "Summary"
  ],
  "note": [
    "审核说明（可选）",
    "Review note (optional)"
  ],
  "kind": [
    "记录类型",
    "Record type"
  ],
  "finding": [
    "发现",
    "Finding"
  ],
  "hypothesis": [
    "假设",
    "Hypothesis"
  ],
  "decision": [
    "决定",
    "Decision"
  ],
  "failure": [
    "失败经验",
    "Useful failure"
  ],
  "procedure": [
    "可复现步骤",
    "Procedure"
  ],
  "closed_direction": [
    "已关闭的方向",
    "Closed direction"
  ],
  "save": [
    "保存",
    "Save"
  ],
  "cancel": [
    "取消",
    "Cancel"
  ],
  "saving": [
    "保存中…",
    "Saving…"
  ],
  "saved": [
    "已保存",
    "Saved"
  ],
  "workspacePath": [
    "本机研究目录",
    "Local research folder"
  ],
  "workspacePathHint": [
    "填写现有目录的完整路径，例如 C:/Research/MyProject。不会自动复制或上传目录内容。",
    "Enter an existing absolute path, such as C:/Research/MyProject. Folder contents are not copied or uploaded."
  ],
  "chapterName": [
    "章节名称",
    "Chapter title"
  ],
  "recordCreated": [
    "研究记录已保存",
    "Research record saved"
  ],
  "chapterCreated": [
    "研究章节已创建",
    "Chapter created"
  ],
  "projectCreated": [
    "研究目录已连接",
    "Research folder connected"
  ],
  "reviewSaved": [
    "人工审核已保存，记录已受保护",
    "Review saved; this record is now protected"
  ],
  "outboxTitle": [
    "待决策",
    "Decisions"
  ],
  "outboxDescription": [
    "常规问题集中排队。紧急问题会单独标记；你的答复会保存到当前项目，并反馈给相关研究会话。",
    "Routine questions wait here. Urgent items are clearly flagged. Your answers are saved to this project and shared with the relevant research session."
  ],
  "pending": [
    "待处理",
    "Pending"
  ],
  "resolved": [
    "已处理",
    "Resolved"
  ],
  "urgent": [
    "紧急",
    "Urgent"
  ],
  "normal": [
    "常规",
    "Normal"
  ],
  "answered": [
    "已答复",
    "Answered"
  ],
  "cancelled": [
    "已取消",
    "Cancelled"
  ],
  "failed": [
    "未完成",
    "Failed"
  ],
  "generalization": [
    "泛化与评估",
    "Generalization"
  ],
  "licensing": [
    "数据与许可",
    "Data & licensing"
  ],
  "marginal_benefit": [
    "边际收益",
    "Marginal benefit"
  ],
  "irreversible": [
    "不可逆操作",
    "Irreversible action"
  ],
  "customAnswer": [
    "补充你的判断（可选）",
    "Add your judgment (optional)"
  ],
  "sendDecision": [
    "提交决定",
    "Submit decision"
  ],
  "dismissDecision": [
    "取消这个请求",
    "Cancel this request"
  ],
  "answerRequired": [
    "请选择至少一项，或填写你的判断。",
    "Select at least one option or write your own answer."
  ],
  "decisionSaved": [
    "决定已保存并反馈给相关会话",
    "Decision saved and shared with the relevant session"
  ],
  "selectedAnswer": [
    "你的答复",
    "Your answer"
  ],
  "knowledgeTitle": [
    "先验知识库",
    "Prior knowledge"
  ],
  "knowledgeDescription": [
    "关于分子数据、模型评估与研究方法的先验知识。按主题阅读，也可以补充自己的理解。",
    "Prior knowledge on molecular data, model evaluation and research methods. Browse by topic and add your own understanding."
  ],
  "knowledgeTopics": [
    "研究主题",
    "Research topics"
  ],
  "knowledgeTopicAll": [
    "全部主题",
    "All topics"
  ],
  "knowledgeTopicAllDescription": [
    "浏览内置先验与自己整理的通用知识；未归入主题的条目也保留在这里。",
    "Browse built-in priors and your own general knowledge, including entries without a topic."
  ],
  "knowledgeTopicCandidates": [
    "建模候选库",
    "Modeling options"
  ],
  "knowledgeTopicCandidatesDescription": [
    "三类指南：特征与输入、模型家族与可选模型、训练与融合机制。按任务选用，不要求固定组合或全部尝试。",
    "Three guides cover features and inputs, model families and optional models, and training and fusion mechanisms. Choose what fits the task; no fixed combination or exhaustive sweep is required."
  ],
  "modelCandidate": [
    "建模候选",
    "Modeling option"
  ],
  "includeModelCandidate": [
    "加入建模候选库",
    "Include in modeling options"
  ],
  "candidateOptions": ["可选内容与输入前提", "Options and input requirements"],
  "candidatePlan": ["候选与比较方法", "Options and comparison plan"],
  "knowledgeTopicData": [
    "数据与划分",
    "Data & splits"
  ],
  "knowledgeTopicDataDescription": [
    "整理分子与活性数据时，核对样本身份、数据来源与划分，排查数据泄漏。",
    "When preparing molecular and activity data, check sample identity, provenance and splits for possible leakage."
  ],
  "knowledgeTopicEvaluation": [
    "验证与泛化",
    "Validation & generalization"
  ],
  "knowledgeTopicEvaluationDescription": [
    "比较模型时，检查统计不确定性、分布变化与增量收益，判断结论适用的范围。",
    "When comparing models, examine uncertainty, distribution shifts and incremental gains to understand where conclusions apply."
  ],
  "knowledgeTopicModeling": [
    "建模与预测",
    "Modeling & prediction"
  ],
  "knowledgeTopicModelingDescription": [
    "设计对照实验，检验增强方法、校准与预测流程，区分有效改进和实现差异。",
    "Use controlled experiments to examine augmentation, calibration and prediction, and separate useful changes from implementation effects."
  ],
  "knowledgeTopicReproducibility": [
    "复现与积累",
    "Reproducibility & memory"
  ],
  "knowledgeTopicReproducibilityDescription": [
    "保留数据与运行环境的依据，记录复现条件、失败方向及后续修订。",
    "Keep data and environment provenance, reproduction conditions, unsuccessful directions and later corrections."
  ],
  "searchKnowledge": [
    "搜索知识、配方或标签…",
    "Search knowledge, recipes or tags…"
  ],
  "archiveEvidence": [
    "归档笔记 · 待复现",
    "Archive note · reproduction needed"
  ],
  "openRecipe": [
    "查看详情",
    "View details"
  ],
  "noKnowledge": [
    "先验知识库还没有内容",
    "Your prior knowledge library is empty"
  ],
  "noKnowledgeDescription": [
    "添加一条研究经验，或写下可重复使用的操作步骤。",
    "Add a research insight or write down reusable steps."
  ],
  "whenToUse": [
    "适用场景",
    "When to use"
  ],
  "limitations": [
    "适用边界",
    "Limitations"
  ],
  "recipe": [
    "操作配方",
    "Practical recipe"
  ],
  "recipePurpose": [
    "配方用途",
    "Recipe purpose"
  ],
  "knowledgeLanguageHint": [
    "正在编辑中文内容。修改后，对应的旧英文翻译会清除；可切换到英文界面补充。",
    "Editing English content. Chinese content is kept; switch the interface language to edit it."
  ],
  "recipeSteps": [
    "操作步骤",
    "Steps"
  ],
  "copyCommand": [
    "复制命令模板",
    "Copy command template"
  ],
  "copied": [
    "已复制",
    "Copied"
  ],
  "evidencePolicy": [
    "证据说明",
    "Evidence policy"
  ],
  "sourceArchive": [
    "来源",
    "Sources"
  ],
  "recorderTitle": [
    "研究记录整理",
    "Research recording"
  ],
  "recorderDescription": [
    "强制将研究活动自动整理为带来源的记忆。若在“模型与偏好”里选择了 OpenAI 账号，Recorder 直接使用该账号，无需单独 API；否则须配置独立 API、认证方式及模型，使用 Chat Completions 兼容接口。未配置或整理失败时，研究会暂停。",
    "Automatically organize research activity into source-linked memory as a required part of research. If you chose the OpenAI account under Models & preferences, the Recorder uses that account directly and needs no API; otherwise configure an independent Chat Completions-compatible API, authentication and model first. Research pauses if Recorder is unconfigured or fails."
  ],
  "apiBaseUrl": [
    "API 地址",
    "API base URL"
  ],
  "model": [
    "模型名称",
    "Model"
  ],
  "apiKey": [
    "API 密钥",
    "API key"
  ],
  "keyStored": [
    "已安全保存；留空保留现有密钥",
    "Key saved; leave blank to keep it"
  ],
  "keyMissing": [
    "尚未保存密钥",
    "No key saved"
  ],
  "keyHint": [
    "独立于 研究对话 的研究模型。密钥只发送到本机保存，不会在页面或研究记录中回显。",
    "Separate from the research chat research model. The key is saved by the local host and is never returned to this page or research records."
  ],
  "batchMin": [
    "每批最少事件数",
    "Minimum events per batch"
  ],
  "interval": [
    "自动整理间隔（分钟）",
    "Batch interval (minutes)"
  ],
  "saveSettings": [
    "保存设置",
    "Save settings"
  ],
  "organizeNow": [
    "整理当前项目",
    "Record this project now"
  ],
  "organizeHint": [
    "手动整理也会调用上方 API，产生相应模型费用。",
    "Manual recording also calls the configured API and may incur model charges."
  ],
  "lastRun": [
    "最近运行",
    "Last run"
  ],
  "neverRun": [
    "尚未运行",
    "Not run yet"
  ],
  "pendingBatches": [
    "待处理批次",
    "Pending batches"
  ],
  "lastError": [
    "最近错误",
    "Last error"
  ],
  "batches": [
    "近期整理批次",
    "Recent batches"
  ],
  "noBatches": [
    "还没有整理批次",
    "No recording batches yet"
  ],
  "noBatchesDescription": [
    "配置并启用后，有证据可整理时才会产生批次。",
    "Batches appear after Recorder is configured and evidence is available."
  ],
  "retry": [
    "重新排队",
    "Queue retry"
  ],
  "retrySaved": [
    "批次已重新排队",
    "Batch queued for retry"
  ],
  "runFinished": [
    "本次整理已完成；没有新证据时不会创建记录",
    "Recording finished; no new memory is created when there is no new evidence"
  ],
  "done": [
    "已完成",
    "Completed"
  ],
  "processing": [
    "处理中",
    "Processing"
  ],
  "batchCount": [
    "条来源事件",
    "source events"
  ],
  "extensionsTitle": [
    "工具与扩展",
    "Tools & extensions"
  ],
  "extensionsDescription": [
    "添加研究工具、保存常用方法，或加载本地扩展。",
    "Add research tools, save recurring methods or load local extensions."
  ],
  "mcpTitle": [
    "MCP 工具服务",
    "MCP tool servers"
  ],
  "mcpDescription": [
    "通过 HTTP 连接服务，或启动本机 stdio 工具。",
    "Connect an HTTP service or launch a local stdio tool."
  ],
  "addMcp": [
    "添加 MCP",
    "Add MCP server"
  ],
  "noMcp": [
    "尚未配置 MCP 服务",
    "No MCP servers configured"
  ],
  "skillsTitle": [
    "常用方法（Skills）",
    "Reusable methods (Skills)"
  ],
  "skillsDescription": [
    "将常用研究方法和步骤保存下来，让研究助手按需使用。",
    "Save recurring research methods and steps for your research assistant to use."
  ],
  "addSkill": [
    "添加 Skill",
    "Add Skill"
  ],
  "noSkills": [
    "尚未保存本地 Skill",
    "No local Skills saved"
  ],
  "pluginsTitle": [
    "研究对话 原生插件",
    "Native research chat plugins"
  ],
  "pluginsDescription": [
    "在 研究对话 对话中打开设置，使用其原生模型、Skills 与插件管理能力。",
    "Open settings inside research chat chat to manage native models, Skills and plugins."
  ],
  "openHarness": [
    "打开 研究对话",
    "Open research chat"
  ],
  "restartNotice": [
    "工具服务和本地插件在重启应用后生效。常用方法保存后会自动发现。",
    "Tool services and local plugins take effect after restarting the app. Saved methods are discovered automatically."
  ],
  "serverName": [
    "服务名称",
    "Server name"
  ],
  "slugHint": [
    "使用小写字母、数字、连字符或下划线。",
    "Use lowercase letters, numbers, hyphens or underscores."
  ],
  "transport": [
    "连接方式",
    "Transport"
  ],
  "httpTransport": [
    "HTTP 服务",
    "HTTP service"
  ],
  "stdioTransport": [
    "本机命令（stdio）",
    "Local command (stdio)"
  ],
  "serverUrl": [
    "服务 URL",
    "Server URL"
  ],
  "command": [
    "启动命令",
    "Command"
  ],
  "args": [
    "参数（每行一项）",
    "Arguments (one per line)"
  ],
  "env": [
    "环境变量（JSON）",
    "Environment variables (JSON)"
  ],
  "headers": [
    "请求头（JSON）",
    "HTTP headers (JSON)"
  ],
  "storedHint": [
    "[stored] 表示已保存的值，保持不变即可保留。空对象 {} 会清空。",
    "[stored] preserves an existing value. An empty object {} clears the entries."
  ],
  "enableServer": [
    "启用这个 MCP 服务",
    "Enable this MCP server"
  ],
  "edit": [
    "编辑",
    "Edit"
  ],
  "remove": [
    "移除",
    "Remove"
  ],
  "removeTitle": [
    "移除 MCP 服务",
    "Remove MCP server"
  ],
  "removeDescription": [
    "移除此扩展配置，并在下次启动时停止加载。",
    "Remove this extension configuration so it is no longer loaded on the next launch."
  ],
  "mcpSaved": [
    "MCP 配置已保存，重启桌面应用后生效",
    "MCP settings saved; restart the desktop app to apply"
  ],
  "mcpRemoved": [
    "MCP 服务已移除，重启后生效",
    "MCP server removed; restart to apply"
  ],
  "skillName": [
    "Skill 名称",
    "Skill name"
  ],
  "skillContent": [
    "SKILL.md 内容",
    "SKILL.md content"
  ],
  "skillHint": [
    "需要包含 YAML frontmatter 的 name 与 description，随后写技能指令。",
    "Include YAML frontmatter with name and description, followed by skill instructions."
  ],
  "skillSaved": [
    "方法已保存，应用会自动发现",
    "Method saved; the app will discover it automatically"
  ],
  "jsonInvalid": [
    "环境变量或请求头必须是有效的 JSON 对象。",
    "Environment variables and headers must be valid JSON objects."
  ],
  "emptyNoProject": [
    "先选择一个研究项目",
    "Choose a research project first"
  ],
  "emptyNoProjectDescription": [
    "连接一个本机目录，或从顶部切换到已有项目。",
    "Connect a local folder or select an existing project above."
  ],
  "requestFailed": [
    "操作未完成",
    "Could not complete the request"
  ],
  "reconnect": [
    "重新连接",
    "Try again"
  ],
  "disconnected": [
    "暂时无法读取研究空间",
    "Could not load the workspace"
  ],
  "disconnectedHint": [
    "请确认桌面服务仍在运行，然后重试。",
    "Check that the desktop service is still running, then try again."
  ],
  "verification": [
    "核验状态",
    "Verification"
  ],
  "eventDetails": [
    "事件详情",
    "Event details"
  ],
  "eventsDescription": [
    "来自真实研究会话的可见活动；模型内部推理不在此展示。",
    "Visible activity from real research sessions; private model reasoning is not shown."
  ],
  "confirmDescription": [
    "确认内容符合你的判断后，记录将进入人工保护状态。",
    "Confirm that this record reflects your judgment. It will then be protected from model edits."
  ],
  "copyFailed": [
    "无法复制，请手动选择文本。",
    "Could not copy. Select and copy the text manually."
  ],
  "lastUpdated": [
    "更新于",
    "Updated"
  ],
  "noHistory": [
    "暂无历史版本",
    "No revision history"
  ],
  "sourceId": [
    "来源编号",
    "Source ID"
  ],
  "recipeFile": [
    "配方文件",
    "Recipe file"
  ],
  "languageSaved": [
    "界面语言已切换",
    "Interface language changed"
  ],
  "eventLabel": [
    "研究事件",
    "Research event"
  ],
  "manualReview": [
    "人工审核",
    "Human review"
  ],
  "enabledStatus": [
    "启用",
    "On"
  ],
  "disabledStatus": [
    "停用",
    "Off"
  ],
  "total": [
    "合计",
    "Total"
  ],
  "recordsUnit": [
    "条记录",
    "records"
  ],
  "optionsHint": [
    "可以选择多项，也可以写下自己的判断。",
    "Select multiple options or write your own answer."
  ],
  "recorderSettingsSaved": [
    "Recorder 设置已保存",
    "Recorder settings saved"
  ],
  "offlineData": [
    "数据更新失败，当前显示的是上次读取的内容。",
    "Refresh failed. Showing the last loaded data."
  ],
  "clearKey": [
    "删除已保存的密钥",
    "Remove saved key"
  ],
  "clearKeyHint": [
    "删除认证所需密钥后研究会暂停；重新配置后才能继续。",
    "Removing a required key pauses research until authentication is configured again."
  ],
  "queued": [
    "已排队",
    "Queued"
  ],
  "error": [
    "错误",
    "Error"
  ],
  "pendingStatus": [
    "等待处理",
    "Pending"
  ],
  "statistics": [
    "研究概览",
    "Research overview"
  ],
  "refreshEvents": [
    "刷新事件",
    "Refresh events"
  ],
  "eventLimit": [
    "摘要展示最近 200 条来源事件；工具请求与返回合并，系统运行细节默认折叠。",
    "Summaries of the latest 200 source events; tool calls and results are paired, with runtime details folded."
  ],
  "evidenceEmpty": [
    "没有关联的来源",
    "No linked sources"
  ],
  "protected": [
    "人工保护",
    "Human protected"
  ],
  "readOnlyEvidence": [
    "来源与历史版本只读；修订会保留原有版本。",
    "Sources and past revisions are read-only. Corrections preserve prior versions."
  ],
  "sourceContents": [
    "查看来源内容",
    "Inspect source content"
  ],
  "skillContentPlaceholder": [
    "---\nname: my-research-skill\ndescription: 说明这个技能在什么情况下使用\n---\n\n写下步骤、输入、输出与检查标准。",
    "---\nname: my-research-skill\ndescription: Explain when to use this skill\n---\n\nDescribe the steps, inputs, outputs and acceptance checks."
  ],
  "confirmSaved": [
    "记录已确认",
    "Record confirmed"
  ],
  "titlePlaceholder": [
    "这条记录最重要的结论是什么？",
    "What is the key point of this record?"
  ],
  "bodyPlaceholder": [
    "写下观察、证据、适用条件与下一步。",
    "Describe the observation, evidence, conditions and next steps."
  ],
  "status": [
    "状态",
    "Status"
  ],
  "fieldRequired": [
    "请填写必填字段。",
    "Complete the required fields."
  ],
  "sessionWorkspaceHint": [
    "切换项目会同步研究对话，并恢复该项目已有的会话或草稿。",
    "Switching projects also restores that project's research conversation or draft."
  ],
  "projectAligned": ["与研究对话同步", "Aligned with research chat"],
  "projectSyncing": ["正在同步研究项目…", "Aligning your research project…"],
  "projectSyncFailed": ["项目同步未完成", "Project alignment incomplete"],
  "projectSyncRetryHint": ["暂时无法确认对话所属项目。重新连接后会显示对应记录。", "The conversation's project could not be confirmed. Reconnect to show its records."],
  "projectSyncTimeout": ["项目切换尚未完成，请重新连接后再试。", "Project switching has not completed. Reconnect and try again."],
  "projectPathRequired": ["请填写已有研究目录的完整路径。", "Enter the full path of an existing research folder."],
  "projectUnavailable": ["目录不可用 · 显示已有记录", "Folder unavailable · saved records"],
  "restartRequired": [
    "重启后生效",
    "Restart required"
  ],
  "recent": [
    "近期",
    "Recent"
  ],
  "chat": [
    "研究对话",
    "Research chat"
  ],
  "decisions": [
    "待决策",
    "Decisions"
  ],
  "settings": [
    "设置",
    "Settings"
  ],
  "modelsPreferences": [
    "模型与偏好",
    "Models & preferences"
  ],
  "recordingSettings": [
    "研究记录整理",
    "Research recording"
  ],
  "toolsSettings": [
    "工具与扩展",
    "Tools & extensions"
  ],
  "settingsTitle": [
    "设置",
    "Settings"
  ],
  "settingsDescription": [
    "在这里管理研究模型、记录整理和常用工具。",
    "Manage research models, memory recording and your everyday tools."
  ],
  "modelSettings": [
    "研究模型",
    "Research models"
  ],
  "modelSettingsDescription": [
    "配置 API 地址、API Key 和模型名称。可添加支持的兼容服务，研究对话与协作者共用所选模型。",
    "Set the API URL, API key and model name. Add a supported compatible service; research chat and collaborators use the selected model."
  ],
  "preferenceSettings": [
    "使用偏好",
    "Preferences"
  ],
  "preferenceSettingsDescription": [
    "调整对话与工作空间的常用偏好。",
    "Adjust your chat and workspace preferences."
  ],
  "configureModels": [
    "配置研究模型",
    "Configure research models"
  ],
  "configurePreferences": [
    "调整偏好",
    "Adjust preferences"
  ],
  "backToSettings": [
    "返回设置",
    "Back to settings"
  ],
  "settingsModelHint": [
    "API Key 对应服务账号，模型名称对应实际调用的模型；请按服务方提供的名称填写。研究记录整理可单独配置 API 地址、Key 与模型。",
    "The API key identifies your service account; the model name identifies the model to call. Use the name supplied by your service. Research recording has its own API URL, key and model settings."
  ],
  "addKnowledge": [
    "添加知识或配方",
    "Add knowledge or recipe"
  ],
  "editKnowledge": [
    "编辑条目",
    "Edit entry"
  ],
  "addToKnowledge": [
    "整理为先验知识",
    "Refine as prior knowledge"
  ],
  "knowledgeKind": [
    "条目类型",
    "Entry type"
  ],
  "knowledgeEntry": [
    "先验知识",
    "Prior knowledge"
  ],
  "recipeEntry": [
    "操作配方",
    "Practical recipe"
  ],
  "builtIn": [
    "内置",
    "Built-in"
  ],
  "personalEntry": [
    "自己添加",
    "Added by you"
  ],
  "activeEntries": [
    "当前条目",
    "Active entries"
  ],
  "archivedEntries": [
    "已归档",
    "Archived"
  ],
  "archiveEntry": [
    "归档条目",
    "Archive entry"
  ],
  "restoreEntry": [
    "恢复条目",
    "Restore entry"
  ],
  "knowledgeSaved": [
    "已保存到先验知识库",
    "Saved to prior knowledge"
  ],
  "knowledgeArchived": [
    "条目已归档，可在已归档中恢复",
    "Entry archived; restore it from Archived"
  ],
  "knowledgeRestored": [
    "条目已恢复",
    "Entry restored"
  ],
  "knowledgeOptional": [
    "补充适用场景与标签（可选）",
    "Add context and tags (optional)"
  ],
  "priorKnowledgeHint": [
    "仅将整理后的内容保存为跨项目先验，不附带项目、会话或来源记录。",
    "Save only the refined content as a reusable prior, without project, session or source records."
  ],
  "knowledgeBody": ["知识正文", "Article"],
  "knowledgeBodyHint": ["用自然段说明概念、原因和例子，无需套用固定模板。可留空。", "Explain the concept, reasoning and examples in paragraphs, without a fixed template. Optional."],
  "knowledgeExtraRecipe": ["附加操作配方", "Additional recipe"],
  "knowledgeExtraNotes": ["额外说明（可选）", "Additional explanation (optional)"],
  "readKnowledge": ["阅读全文", "Read article"],
  "knowledgeSummary": [
    "内容摘要",
    "Summary"
  ],
  "lineHint": [
    "每行一项，可留空。",
    "One item per line; optional."
  ],
  "knowledgeTags": [
    "标签",
    "Tags"
  ],
  "knowledgeSources": [
    "参考来源",
    "References"
  ],
  "knowledgeSourcesHint": [
    "每行填写一个链接或来源说明；没有来源时可留空。",
    "Enter a link or reference per line; leave blank if there is no source."
  ],
  "recipeInputs": [
    "所需输入",
    "Inputs"
  ],
  "recipeOutputs": [
    "预期输出",
    "Outputs"
  ],
  "recipeAdvanced": [
    "命令模板（可选）",
    "Command template (optional)"
  ],
  "commandTemplate": [
    "命令模板",
    "Command template"
  ],
  "commandTemplateHint": [
    "仅保存和复制文本，不会自动执行。",
    "Stored and copied as text; never run automatically."
  ],
  "linkedMemorySource": [
    "来自研究记录的固定版本",
    "Linked to a fixed research-memory revision"
  ],
  "noKnowledgeSources": [
    "未添加参考来源",
    "No references added"
  ],
  "builtInModified": [
    "内置 · 已修改",
    "Built-in · edited"
  ],
  "builtInOriginal": [
    "内置原版",
    "Original built-in version"
  ],
  "builtInEditHint": [
    "修改会保存在你的知识库中，更新应用后仍然保留。内置原版与修改历史会一并保存。",
    "Your edits stay in your library across app updates. The original entry and revision history are kept."
  ],
  "recipePurpose": [
    "配方用途",
    "Recipe purpose"
  ],
  "archiveDescription": [
    "条目会从当前知识库列表中收起，可随时恢复。",
    "The entry will be hidden from the active library and can be restored anytime."
  ]
}

export function translate(language, key, ...values) {
  let result = strings[key]?.[language === 'en' ? 1 : 0] ?? key
  values.forEach((value, index) => { result = result.replaceAll(`{${index}}`, String(value)) })
  return result
}
