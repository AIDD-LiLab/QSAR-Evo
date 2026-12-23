# {{APP}} User Guide

Supplementary documentation · Software version {{VERSION}} · Windows, macOS and Linux · {{DATE}}

## 1. What {{APP}} is

{{APP}} is a desktop workspace for QSAR (quantitative structure–activity and structure–property relationship) research carried out together with a team of AI agents. You describe a research question in a chat; a lead agent plans the work and hands steps to specialist agents that propose experiments, run them, evaluate the results independently, replay them and curate what was learned. Everything that matters is kept in a structured, human-reviewable **research memory**, and the agents ask you for a decision when a choice is genuinely yours.

The application implements the multi-agent design described in the accompanying paper: a coordinating agent (ORCHESTRATOR) with five specialist agents, a research-trace memory with parent/child links, artifacts and revision history, and an Outbox through which agents escalate decisions to a person. It works with any model service that offers an OpenAI-style or Anthropic-style API.

| Concept in the paper | Where you find it in the application |
|---|---|
| ORCHESTRATOR coordinating agent | **Research chat** – the agent you talk to |
| IDEA, EXECUTE, EVALUATE, REPRODUCE, CURATOR specialists | Started by ORCHESTRATOR from the chat; observed on the **Agents** page |
| Research-trace memory (nodes, parents, artifacts, versions, human review) | **Research memory** |
| Performance tracking across experiments | **Model performance** card in Research memory |
| Outbox (escalation to a person, normal or urgent) | **Decisions** |
| Background writing of memory from raw activity | **Research recording** (settings) |
| Prior knowledge shared across projects | **Prior knowledge** |
| Literature access | Zotero (optional) and web search, in **Settings → Tools & extensions** |

## 2. Quick start (about ten minutes)

1. **Start the application** (section 3).
2. **Connect a model**: Settings → Models & preferences → Configure research models → add your API address, key and model name (section 5).
3. **Create a project**: *New project* at the top, give it a name and at least one metric you care about, for example RMSE with "lower is better" (section 6).
4. **Open Research chat**, choose a starter card or describe your task, and send it (section 7).
5. Watch the specialists work on the **Agents** page (section 9) and read what they record in **Research memory** (section 10).
6. **Confirm or correct** the records that matter, answer anything waiting in **Decisions** (section 12), and keep going.

## 3. Installing and starting

**Requirements.** Windows 10/11 (64-bit), macOS (Apple silicon or Intel) or Linux (x64), and an API key for a chat model. Optional: Python 3.10 or newer if you want the one-click Zotero connection (section 15), and whatever scientific software your own experiments need (Python, RDKit, scikit-learn and so on), because the agents use the tools that exist on your computer.

**Start.** {{APP}} is run from source: install Git and Node.js 22 or newer, then follow *Getting started* in the project's README (`git clone`, `npm ci`, on Windows `npm run prepare:windows`, then `npm start`). There are no prebuilt packages to download.

**Closing.** Closing the window leaves the application running in the system tray. Choose **Quit** from the tray icon to stop it completely. Quit before starting a newer version, and before copying the data folder.

**Upgrading.** A new version comes as a new application folder and reuses the same data, so your projects, memory and settings carry over.

**Interface language.** The interface is English by default, regardless of the language of the operating system. A language selector at the bottom of the sidebar switches to the Chinese interface and remembers the choice. Only interface text changes: the knowledge library and the requests the application writes for you stay in English, and the research assistant answers in the language you write in.

**Where your data lives.** Everything is stored locally in the application data folder: `%APPDATA%\{{APP}}\harness` on Windows, `~/Library/Application Support/{{APP}}/harness` on macOS and `~/.config/{{APP}}/harness` on Linux. It holds your settings and stored credentials, chat sessions, research memory, decisions, the prior-knowledge library and the project folders the application creates for you.

## 4. The workspace at a glance

The sidebar lists the seven areas of the application. A project selector, the **Project metrics** button and **New project** sit in the top bar; the chosen project is shared by every page.

| Area | Use it to |
|---|---|
| **Research chat** | Talk to ORCHESTRATOR, who coordinates the specialists |
| **Research memory** | Browse, review and edit the structured record of the work |
| **Agents** | See what each agent role was asked and what it returned, by round, with statistics |
| **Prior knowledge** | Read and maintain methods knowledge shared across all projects |
| **Decisions** | Answer questions the agents have escalated to you (a badge shows how many are waiting) |
| **Overview** | See the project at a glance |
| **Settings** | Models, research recording, tools and extensions |

![The project overview: memory counts, recent records, decisions waiting for you and literature access](images/overview.png)

The **Overview** page shows how many memory records exist, how many you have reviewed, how many decisions await you and how many recent source events were captured. It also lists the latest records, the decisions waiting for your answer, and whether literature tools are connected.

## 5. Connecting a model

The application is not tied to one vendor. Research chat, ORCHESTRATOR and every specialist use the model you select.

![Settings → Models & preferences](images/settings-overview.png)

1. Open **Settings → Models & preferences** and choose **Configure research models**.
2. Choose **Add custom connection** (or **Add catalog connection** for a ready-made provider).
3. Fill in the connection:
   - **Connection ID** – a short lowercase name that identifies the connection, for example `my-lab-api`.
   - **Display name** – what you will see in the model picker.
   - **API base URL** – including any required prefix such as `/v1`.
   - **API protocol** – *Chat Completions*, *Responses* or *Anthropic Messages*, whichever your service implements.
   - **API key** – stored locally and never shown again.
   - **Models** – one or more **Model ID** values exactly as your service names them (use **Fetch available models** where the service supports it), each with an optional display name.
4. Save. Adding a connection does not switch your current conversation and does not send a test request.

![The Models page lists your connections](images/settings-models.png)

![Adding your own API address, key and model name](images/settings-add-connection.png)

**Choosing the model.** The model picker is at the bottom right of the chat input. Pick the connection and model there; ORCHESTRATOR and every specialist it starts then use that selection. The last entry of the picker, **Add your own API & model…**, opens the settings page above, so you can add a model even when none is configured yet.

![The model picker, with the shortcut for adding your own API and model](images/model-picker.png)

Replies can be long: the application allows up to 32,768 output tokens per model reply.

The background **Research recording** component has its own, separate API address, key and model (section 14), so you can use a cheaper model for it.

## 6. Projects and metrics

A project ties together a working folder, a set of metrics, its chat sessions, its research memory and its decisions. Switching projects switches all of them at once, without sending any message or starting any experiment. The prior-knowledge library, models and tools are shared by all projects.

**Create a project.** Choose **New project**, enter a name and define at least one evaluation metric: a name, an improvement direction (*Lower is better* or *Higher is better*), and optionally a unit or scale and a definition of how it is calculated. Leave the folder blank and the application creates a private working folder; or open **Use an existing data folder (optional)** to bind a folder you already have.

![Creating a project: a name and at least one metric](images/project-dialog.png)

**Edit metrics later.** **Project metrics** in the top bar edits the project name and metric definitions. The definitions are versioned and are read by the agents before they plan or evaluate, so they always judge results against *your* definition of success. Changing a metric affects later results only; earlier performance points keep the definition they were recorded with. If two windows edit at once, the second save is refused and asks you to reload.

![Editing the project name and metric definitions](images/project-metrics.png)

**Always browsable.** Saved records stay available even while a project's folder is temporarily unreachable; the project selector marks that state.

## 7. Research chat

Research chat is where you work with ORCHESTRATOR. Choose a project first; the sessions, drafts and attachments you see belong to that project.

![The start screen: four starter cards, the permission chip, the model chip and the session list](images/chat-start.png)

- **Starter cards** – *Inspect molecular data*, *Design a modeling plan*, *Compare model results* and *Transfer research experience* add an editable draft to the input. They never send anything or overwrite your text.
- **Permission chip** (default *Workspace Write*) – what the agents may do on your computer. The default lets them read and write inside the project folder; stricter presets are available, and *Full access* requires an explicit confirmation of the risk. The setting applies to new sessions, or you can change it for the current one.
- **Model chip** – the selected model and its reasoning-effort setting.
- **Sessions** – the left list shows the project's conversations; each can be searched, resumed and kept separate. The list can be collapsed to give the chat more room.

![A conversation: ORCHESTRATOR's reply, your next request and the tool calls it triggers](images/chat-conversation.png)

![The end of a conversation, with the per-turn statistics under the input](images/chat-summary.png)

Above a conversation, the **Chat** and **Trajectory** tabs switch between the readable dialogue and the step-by-step trace of model calls and tools; the **N subagents** menu lists the specialist sessions ORCHESTRATOR started, and **Session log** downloads the whole session. Below the input, a line of statistics shows turns, steps, model and tool time, time to first token, cache hits and token counts.

**What to ask.** Concrete requests work best: name the data file, the endpoint, the metric and what must not change. For example:

- "Inspect `bace_pic50.csv` and report duplicate SMILES, missing potencies and the value range. Do not train anything."
- "Use IDEA to propose three comparable modeling options for this data set, then use EXECUTE to run the chosen ones in `runs/exec-1` without overwriting anything, then use EVALUATE to recompute the metrics independently."
- "Build the best model you can on a fixed scaffold split and keep improving the held-out RMSE round by round." (with automatic iteration switched on, section 9)
- "Use REPRODUCE to rerun the recorded configuration into a new folder and report any discrepancy, then use CURATOR to summarize what is settled, what should stop and what is still open."
- "One choice needs my judgment: file it in Decisions and carry on with anything independent."

## 8. The research agents

ORCHESTRATOR keeps the task context, decides the next step and combines results. Experiments are carried out by the specialists: the built-in shell tools are reserved for them and are not exposed to ORCHESTRATOR. Each specialist runs in its own fresh conversation, receives only the task ORCHESTRATOR gives it, and returns a result and any failure to ORCHESTRATOR.

| Role | What it does |
|---|---|
| **ORCHESTRATOR** | Plans, delegates, integrates results; the only agent that talks to you and the only one that can raise a decision |
| **IDEA** | Investigates and proposes candidate experiments, consulting Zotero and web search when they are connected |
| **EXECUTE** | Carries out the chosen experiment and returns scripts, results and files |
| **EVALUATE** | Recomputes and compares results independently; the only specialist that may record model-performance points |
| **REPRODUCE** | Replays the original run from its recorded configuration and reports whether the numbers agree |
| **CURATOR** | Synthesizes what is settled, what failed and what remains open into a memory record |

**Rounds.** A research round starts with IDEA or EXECUTE and ends when an independent EVALUATE completes; a later REPRODUCE or CURATOR still belongs to that round. If you have already fixed the experiment, ORCHESTRATOR may skip IDEA and say so; results still need an independent EVALUATE, and ORCHESTRATOR's own arithmetic or an EXECUTE self-check does not replace it.

**Built-in safeguards.** Only ORCHESTRATOR starts specialists; specialists cannot start further agents or open question cards; ORCHESTRATOR does not run shell commands; and only a trusted EVALUATE session can record performance points. ORCHESTRATOR chooses each next step, for example whether to start REPRODUCE or CURATOR. A program-kept ledger records every dispatch (role, run, outcome, times), and ORCHESTRATOR can see which executed runs still await an independent evaluation.

## 9. The Agents page

**Agents** gives a read-only overview of the collaboration, built from the dispatch ledger and the captured session events. It adds no collection of its own and does not influence any agent. Run controls are in the action bar at the top of **Research chat**; this page shows execution history and statistics only.

![The Agents page: totals and one row per role](images/agents-overview.png)

- **Totals** – research rounds, specialist runs (succeeded and failed), independent evaluations, tool calls (with how many failed) and token usage.
- **By role** – per role: runs, how many succeeded or failed, messages received and returned, tool calls, input and output tokens, total and average time, and last activity. For ORCHESTRATOR, *received* means your requests and *returned* means its replies; for a specialist, *received* is the task ORCHESTRATOR gave it and *returned* is the result it handed back.
- **By round** – each round shows the role chain it went through, your requests, ORCHESTRATOR's reply and every dispatch. Expand a dispatch to read the task the specialist received, the result it returned and a summary of its tool calls. Requests you make after the last completed round are listed separately.

![One round expanded: your requests, ORCHESTRATOR's reply and the dispatches](images/agents-rounds.png)

Each round shows its tool-call error count, so you can see where a specialist had to retry. Each message shows its first 1,200 characters and the newest 60 dispatches carry text; the complete text is under **Research memory → Source events**. The page reloads when you open it and every 15 seconds; a specialist appears as soon as it has finished.

**Automatic iteration.** Open **Research chat** and use the action bar above the conversation: **Auto-iterate** in expert mode or **Start guided research** in guided mode. Review the goal or study brief, set the limits and confirm. The request goes into the chat as your message. While running, the same button shows the number of rounds completed; press it again to stop or change the limits. The Agents page has no duplicate switch or settings form. ORCHESTRATOR uses each independent evaluation to choose the next round of proposal, experiment and assessment, so you do not have to type another request for every round. The dialog contains the round, time, specialist-dispatch, stagnation and optional target limits, and shows the current status and stopping reason. **Start again** requires a new confirmation and opens a new budget. ORCHESTRATOR still files a decision for choices that are yours.

## 10. Research memory

Research memory is the structured record of what the project has tried, found, decided and why. Agents write to it as they work, you can add and correct records yourself, and the required Recorder (section 14) organizes captured activity into durable records. It has three views, chosen with the tabs at the top, plus a search box that searches titles and content.

### 10.1 Trace graph

![The research map: each box is a record; arrows run from parent to child](images/memory-graph.png)

The **Trace graph** draws every record as a card and every parent–child relationship as an arrow. Chapters are labels only; records without a parent are starting points. Drag the canvas, scroll to explore, use **−** and **+**, **Fit width** or **100%**, and press Tab to move between cards (Enter or Space opens one). Searching keeps the matching records' real ancestors visible. Press the **+** on a card to add a child.

When one record's output file is used as another record's input, the two records are linked. These file links are hidden to keep the picture calm: hover over or focus a card and its links light up, or switch them all on with **All file links**.

### 10.2 List and source events

![The list view, filterable by review state](images/memory-list.png)

**List** shows the records as cards and, when records are waiting for review, adds filters for *All*, *Pending review* and *Reviewed*.

![Source events: a readable summary of what actually happened](images/memory-events.png)

**Source events** is the evidence behind the memory: the latest 200 captured events with each tool call paired with its result and runtime noise folded away. A record cites the events it was derived from, so you can always trace a statement back to what actually ran.

### 10.3 A record

![A record laid out as Question, Finding, Decision, Rationale and Details](images/memory-node.png)

Every record is laid out like the node card in the paper's Figure 2:

- **Question** – what the record addresses.
- **Finding** – what was observed, with values and sources.
- **Decision** – what was decided, or what happens next.
- **Rationale** – why, with the evidence and its limits.
- **Details** – optional: commands, hashes, long tables.

Below the card are the **parent** and **children** links, **Artifacts and files** (inputs and outputs with their fingerprints, flagged if a file changed afterwards), **Evidence & sources** (the source events) and the **Revision history** (v1, v2, …, marking human confirmations and corrections). A record has one of six types: *Finding*, *Hypothesis*, *Decision*, *Useful failure*, *Procedure* or *Closed direction*.

To keep records scannable, agents are held to short fields (about 300 characters for the question, 1,000 for the finding, 500 for the decision and 800 for the rationale); anything longer is moved, without loss, into **Details**. Internal identifiers and file-system paths are replaced by plain wording, and text you write yourself is never altered. Record text supports simple Markdown: paragraphs, lists, tables, code and bold.

### 10.4 Reviewing, correcting and adding records

Records written by an agent or the recorder start as **Pending review**. Open a record and choose:

- **Confirm this record** – you checked it; it becomes *Reviewed*.
- **Correct record** – edit the title and fields, choose the parent, chapter and type, and add a review note. The correction is saved as a new revision; the old one stays in the history.

![Correcting a record: every field is editable, and the parent can be changed](images/node-edit.png)

Further actions in a record: **Add child node** (continue the research from it), **Record model result** (attach a measured performance value to it, section 11) and **Refine as prior knowledge** (opens the prior-knowledge form pre-filled with this record so that you can turn a project finding into general knowledge; nothing is saved until you save it). Choosing **No parent (research starting point)** detaches a record. Self-links, links between projects and cycles are rejected. Use **Add a record** at the top to write a record yourself and **New chapter** to group records.

## 11. Model performance

![The Model performance card: one metric at a time, with best-so-far](images/model-performance.png)

The card next to the memory compares measured results across experiments. Choose one **Metric** from the dropdown; when that metric has several comparison conditions (different endpoint, evaluation protocol, direction, unit or definition) choose one group, because results are only plotted together when all of those match. The chart shows each experiment and the best value so far in the metric's own direction; the horizontal axis is the order of experiments, not training epochs. Expand **Values and research nodes** for exact numbers and links to the records.

Use **Record** to enter a result yourself: pick the research record it belongs to, the metric, the model or experiment name, the measured value, the endpoint and the evaluation protocol (state the data version, the split and how results were aggregated). Every point stores a snapshot of the metric definition and links to an exact revision of its record, so later edits never rewrite it. A mistaken result can be **retracted** with a reason: it leaves the curve while its value, source and reason remain on file.

## 12. Decisions

Agents are asked to raise a decision only when the choice is genuinely a person's: a generalization or evaluation question, a data or licensing issue, whether more effort is worth the marginal benefit, or an irreversible action. ORCHESTRATOR judges when; there is no keyword trigger.

![A decision waiting for an answer, with its context and options](images/decisions.png)

- **Normal** requests are filed on this page and the agent continues with independent work; the dependent step waits. An idle session picks your answer up when you continue the conversation, and a running session receives a notice.
- **Urgent** requests make the agent wait for you through a question card in the chat.
- The sidebar badge counts what is pending. Each decision shows its category, the question, the context in plain language, the options (each with a description) and an **Add your judgment** box; submit with **Submit decision**. The **Resolved** tab keeps the history.
- Answers are saved with the project. A cancelled, empty or failed answer is stored as such and is never treated as approval.

## 13. Prior knowledge

Prior knowledge is a local library of general QSAR methods knowledge that is shared by all projects and kept separate from any project's memory. It contains twelve short articles (endpoints, sample independence, uncertainty, distribution shift, added information, reproducibility, negative results and more) and three consolidated modeling guides: features and inputs, model families with optional algorithms, and training and fusion mechanisms. The guides list the options, their preconditions and how to compare them.

![The library, browsable by topic](images/knowledge.png)

Browse by topic (*Data & splits*, *Validation & generalization*, *Modeling & prediction*, *Reproducibility & memory*, or *Modeling options* for the guides), search the text, or open **Read article**.

![An article opened for reading](images/knowledge-article.png)

You can **add** your own knowledge or recipe (a title, a one-line summary and a few paragraphs; recipes add inputs, steps and a command template), **edit** any entry including built-in ones (the entry is then marked *Built-in · modified*), **archive** and restore entries, and review their revision history. Built-in content can be updated without overwriting your changes. The library stores no sources, session identifiers or private project history, so it can be shared as content only. Agents search and read it during their work but cannot write to it; saving a recipe never runs a command or calls a model.

## 14. Research recording

Memory can be written by the agents themselves while they work. **Research recording** is required: an independent Recorder reads captured activity in batches and drafts memory records from it. Configure its connection before starting research. It has no disable switch, including for projects created in older versions.

![Research recording settings](images/settings-recorder.png)

1. Open **Settings → Research recording**.
2. Enter the recorder's own **API base URL**, **Model** and **Authentication**. Enter its **API key**, or explicitly choose no authentication for a compatible local service. It never reuses chat or login credentials.
3. Choose **Minimum events per batch** (default 12) and **Batch interval (minutes)** (default 20).
4. Save the settings. A persistent warning indicates missing configuration or failed recording.

Specialist turn ends and a background check every 20 seconds form batches when enough events have accumulated or the oldest has waited long enough. Every ORCHESTRATOR turn also drains the remaining activity regardless of those thresholds, as does closing a research session. The next research step waits for organization and receives updated memory. **Record this project now** processes pending events on demand. Each batch is a separate model session with no tools, containing the system prompt, new events, relevant existing memory and complete pending human corrections. Its transcript and plan can be inspected under **Recent batches**. A valid *skip* creates no records; it is a completed check rather than a recording failure. Recorder output retains its review status and the same field limits as agents' records. **Evidence batches are automatically sent to the Recorder API you configure**, and captured activity is also kept locally.

If configuration is missing, no research model request or tool execution starts. A recording or storage failure pauses the project; repair the problem, then choose **Retry** in recording settings. Already saved valid plans are reused without another model request. A request interrupted before its answer was saved requires an explicit retry. Fixing Recorder does not automatically restart research: confirm the study scope again to resume automatic iteration.

## 15. Literature, tools and extensions

![Tools & extensions: literature access, MCP servers and reusable methods](images/settings-tools.png)

**Literature access.** The *Literature access* panel (also summarized on the Overview page) shows which sources the agents can really use right now. IDEA searches your **Zotero** library first and then the web. If Zotero is not connected, IDEA is told so and must say so instead of claiming a library search. None of the specialists receive Zotero tools that modify your library.

- **Web search** follows the connection chosen under **Settings → Models & preferences**. With **API** it uses a search API key that you enter on that page, in the *Web search API* box, kept apart from your model keys. With **OpenAI account**, signed in and enabled, it searches through that account with the built-in web search of ChatGPT, so there is nothing to enter and the request counts against the account's plan; if the account or plan does not allow it, the search reports why and does not switch to another service. It returns snippets and links and does not download pages.
- **Zotero** is connected through the third-party open-source *Zotero MCP* server (MIT licence). {{APP}} does not bundle or redistribute it. Choose **Install Zotero MCP (optional)**, read the information dialog (project, fixed version, licence, location, requirements, download size, access), tick the consent box and choose **Install**. Your computer then downloads the pinned release from PyPI, checks its SHA-256, installs it into a private environment inside the application data folder (your system Python is untouched) and saves it as an MCP server. Restart the application afterwards. Python 3.10 or newer is needed; it is searched for automatically, or you can name it. You can uninstall it from the same place. If you already have `zotero-mcp`, choose **Use the zotero-mcp already on this computer**; **Configure manually** is also available.
- In Zotero, enable the local interface that lets other applications on the computer talk to Zotero, and keep Zotero running.

![The consent dialog for the optional Zotero MCP installation](images/settings-zotero.png)

**MCP tool servers.** *Add MCP server* connects an HTTP service or launches a local tool over stdio. **Reusable methods (Skills)** stores recurring methods and steps for the agents to use. Local compatible plugins can also be loaded. MCP servers and plugins take effect after a restart; skills are discovered automatically. If you ever want to start without your extensions, choose **retry with extensions disabled** in the startup message: your saved configuration, settings, skills, memory and core agent roles stay active.

## 16. Privacy, data and safety

| Feature | What is sent | To whom |
|---|---|---|
| Research chat and specialists | Your messages, tool results and the file content the agents read | The model service you configured |
| Web search | The search query | Your search API service using the key you entered, or OpenAI (ChatGPT) using your signed-in account when that connection is chosen |
| Research recording (if enabled) | Batches of captured events and related memory | The recorder API you configured |
| Zotero MCP | Reads your library locally; some of its tools send DOIs to a third-party service | Third party, per the tool |
| Installing Zotero MCP | Download of the package and its dependencies | PyPI |
| Memory, decisions, knowledge, settings | Nothing | Stored only on this computer |

API keys are kept in local credential storage, separate from memory and knowledge, and are not returned to the interface. Secret-looking text in captured events is redacted on a best-effort basis before it is stored. The session telemetry exporter of the underlying runtime is switched off in this build, and update checks are disabled.

**Backup and sharing.** Quit the application first, then copy the application data folder. It contains your credentials, so treat a backup as secret and do not share it as a program package. To share a project's findings, share its working folder or export what you need; memory itself lives in the application data folder.

**Agent permissions.** The agents act with the permissions shown on the chat's permission chip; the default *Workspace Write* keeps them inside the project folder.

## 17. Tips for smooth use

- **Short project paths.** Keep project folders in short paths, because Windows limits path length.
- **Running Node.js scripts.** Ask the agents to write results to files from inside the script rather than redirecting or capturing output; the agents' built-in instructions already say so.
- **After adding tools.** MCP servers and plugins load at startup, so restart the application after adding one. Skills are picked up automatically.
- **Quitting.** Closing the window keeps the application in the tray; choose **Quit** from the tray icon to stop it completely.
- **Empty pages.** The Agents page fills after the first specialist has finished, and the trace graph fills as agents save records, as the recorder runs, or when you use **Add a record**.
- **Recording on demand.** **Record this project now** becomes available once Research recording is enabled and events are waiting.
- **Zotero.** Restart the application after installing the Zotero connection, and keep Zotero running with its local interface enabled.
- **Model selection.** Make sure a model is selected in the picker, and that the API address, protocol, key and exact model ID match what your service provides.
- **Language.** The language selector at the bottom of the sidebar switches the interface text; library content and the requests written for you stay in English.

## Appendix A. The example project used in this guide

The screenshots come from one real session on the public BACE-1 data set (1,513 compounds with SMILES and pIC50). A single request asked for the best model on a fixed Bemis-Murcko scaffold split (1,210 training and 303 test compounds) and switched on automatic iteration for three rounds. ORCHESTRATOR planned each round, IDEA proposed the change, EXECUTE ran it with RDKit and scikit-learn and EVALUATE recomputed every number independently; the session produced nine research records, ten recorded experiments for the primary metric and one pending decision, which makes it a convenient place to look at every page described above. A training-mean baseline reached a held-out RMSE of 1.39 pIC50 and an ECFP4 random forest 0.86; the later rounds moved the result by less than the split's own noise, and the evaluation said so. The values shown illustrate how results are recorded and displayed.

## Appendix B. Glossary

| Term | Meaning |
|---|---|
| **ORCHESTRATOR** | The coordinating agent you talk to |
| **Specialist** | IDEA, EXECUTE, EVALUATE, REPRODUCE or CURATOR, started by ORCHESTRATOR in a fresh conversation |
| **Round** | One IDEA/EXECUTE start through an independent EVALUATE, with any later REPRODUCE or CURATOR |
| **Automatic iteration** | ORCHESTRATOR starting the next round by itself, within a round limit, an optional target and a stagnation limit |
| **Dispatch ledger** | The program-kept list of every specialist run, with outcome and times |
| **Record / node** | One entry of the research memory |
| **Parent / child** | The link from the record a piece of work followed to the record that followed it |
| **Artifact** | A file registered as the input or output of a record, with its fingerprint |
| **Chapter** | A label that groups records; it creates no parent–child link |
| **Source event** | A captured step of a session (message, tool call, result) that a record cites |
| **Decision / Outbox** | A question an agent files for you, normal or urgent |
| **Recorder** | The required independent model that organizes captured activity into research memory |
| **Recipe** | A prior-knowledge entry with inputs, steps and a command template |
| **MCP** | A protocol for connecting external tool servers |
| **Skill** | A saved, reusable method the agents can follow |

## Appendix C. Feature index

| Area | Features |
|---|---|
| Models | Custom API address, key and model ID; three protocols; model picker with an add-your-own entry; separate recorder API |
| Projects | Named projects, versioned metric definitions, managed or existing folders, isolated sessions and memory |
| Chat | Automatic-iteration action bar with confirmation and run limits, starter cards, permission presets, model and effort selection, sessions, trajectory view, session log, per-turn statistics |
| Agents | ORCHESTRATOR plus five specialists in independent contexts, dispatch ledger, restricted performance recording, read-only execution history and statistics by round and role |
| Memory | Trace graph, list, source events, structured cards, parent/child links, artifact lineage, revision history, review, search, chapters |
| Performance | Per-metric curves, comparison groups, best-so-far, recording with definition snapshots, retraction |
| Decisions | Normal and urgent requests, four categories, options and free-text answers, history |
| Knowledge | Twelve articles, three modeling guides, topics, search, own entries and recipes, archive and revisions, create from a record |
| Recording | Optional batched writer with its own model, thresholds, on-demand run, stored transcripts |
| Literature | Optional Zotero MCP installation with consent, web search, live connection status |
| Extensions | MCP servers, skills, local plugins, safe-mode retry |
| Privacy | Local storage, separate credentials, telemetry switched off |
