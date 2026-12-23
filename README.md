<h1 align="center">QSAR-Evo</h1>

<p align="center"><b>A desktop workspace where a team of AI agents plans, runs and checks QSAR experiments, and remembers every step.</b></p>

<p align="center">
  <a href="#getting-started">Getting started</a> ·
  <a href="#first-steps">First steps</a> ·
  <a href="docs/user-guide/User-Guide.pdf">User guide</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="#citation">Citation</a>
</p>

<p align="center">
  <img alt="License: AGPL-3.0-only" src="https://img.shields.io/badge/license-AGPL--3.0--only-2f7d6d">
  <img alt="Platform: Windows, macOS, Linux" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-2f6f9f">
  <img alt="Version 0.4.2" src="https://img.shields.io/badge/version-0.4.2-8a6d2f">
  <img alt="Node.js 22 or newer" src="https://img.shields.io/badge/node-%E2%89%A522-3c873a">
  <img alt="Interface: English, Chinese" src="https://img.shields.io/badge/interface-English%20%7C%20Chinese-6b5b95">
</p>

<p align="center"><img src="docs/images/chat.png" width="900" alt="Research chat: the written result of three automatic rounds on BACE-1 inhibitor potency"><br><sub>A real run: one request, three automatic rounds on the public BACE-1 inhibitor data.</sub></p>

## Overview

QSAR-Evo is the desktop application of the QSAR-Evo framework for human-in-the-loop, multi-agent QSAR model development. You describe a modeling task in a chat. A lead agent hands the work to specialist agents that propose experiments, run them and check the numbers independently. Everything they do is saved as a research memory you can browse, review and correct, and the agents ask you whenever a choice is yours.

The application runs on your own computer and works with any model service that offers an OpenAI-style or Anthropic-style API, including locally deployed models.

## Contents

- [Features](#features)
- [Getting started](#getting-started)
- [First steps](#first-steps)
- [Research modes](#research-modes)
- [How it works](#how-it-works)
- [Model connections](#model-connections)
- [Data and privacy](#data-and-privacy)
- [Documentation](#documentation)
- [Development](#development)
- [Contributing](#contributing)
- [Citation](#citation)
- [License and acknowledgements](#license-and-acknowledgements)

## Features

- **A research team, not a single assistant.** One lead agent plans and talks to you; five specialists each work in a fresh conversation, so a result is never graded by the agent that produced it.
- **Independent evaluation.** Only the evaluation agent can register a model result, and it recomputes metrics from the saved predictions.
- **A research memory you can trace.** Every record is a card (Question, Finding, Decision, Rationale) linked to its parent, its files and the events it came from, with full revision history. Agent-written records stay *pending review* until you confirm them.
- **Automatic iteration within limits you set.** Confirm a goal once; the agents iterate until the round, time, dispatch or no-improvement limit is reached, or a decision needs you.
- **You stay in control.** Choices that belong to a person (scope, licensing, another round, an irreversible step) go to a Decisions queue with plain-language options.
- **Built-in modeling knowledge.** A catalog of 35 feature, model, training and ensemble components, and a shared library of 12 practice articles and 3 modeling guides that the agents search while they work.
- **Literature and tools.** Optional Zotero library search, web search and page fetch, MCP servers, Skills and local plugins.
- **Your own models.** OpenAI Chat Completions, OpenAI Responses and Anthropic Messages connections, or an OpenAI account sign-in.

### The agents

| Agent | Role |
|---|---|
| **ORCHESTRATOR** | Plans, delegates, integrates; the only agent that talks to you |
| **IDEA** | Proposes candidate experiments, using the component catalog, literature and web search |
| **EXECUTE** | Implements and runs the chosen experiment, saving scripts, results and a run manifest |
| **EVALUATE** | Recomputes results independently and records model performance |
| **REPRODUCE** | Replays a run from its manifest and checks that the numbers agree |
| **CURATOR** | Summarizes what is settled, what failed and what is open |

## Getting started

QSAR-Evo is run from source. There are no prebuilt packages to download.

### Requirements

| Requirement | Notes |
|---|---|
| Windows 10/11 (x64), macOS or Linux (x64) | Day-to-day development and testing is on Windows |
| [Git](https://git-scm.com/) | To get the source |
| [Node.js](https://nodejs.org/) 22 or newer, with npm | Node.js 24 is recommended |
| A chat model | An API key for an OpenAI-style or Anthropic-style service, a local model server, or an OpenAI account |
| Python 3.8 or newer with your modeling packages | For the experiments. The agents use what is already installed on your computer (for example RDKit and scikit-learn); the application installs nothing into Python |
| Python 3.10 or newer | Optional, only for the one-click Zotero connection |

On Windows, PowerShell and the .NET Framework C# compiler that ships with Windows are used once to build a small launcher.

### Install and run

```bash
git clone https://github.com/AIDD-LiLab/QSAR-Evo.git
cd QSAR-Evo
npm ci
npm run prepare:windows   # Windows only, once after each npm ci
npm start
```

`npm ci` downloads Electron and the runtime packages, so the first install takes a few minutes. `npm start` shows a startup screen and then opens the QSAR-Evo window.

- **Stopping.** Closing the window keeps the application in the system tray. Choose **Quit** from the tray icon to stop it.
- **Checking the installation.** `npm run smoke:autoqsar` boots the full runtime without calling any model and reports whether it passed.
- **Updating.** `git pull`, then `npm ci` again (and `npm run prepare:windows` on Windows).
- **Your data** is kept outside the source folder (see [Data and privacy](#data-and-privacy)), so updating or deleting the checkout does not remove your projects.

## First steps

1. **Start QSAR-Evo** with `npm start` and choose your preferred research mode. You can choose later or change it in Settings.
2. **Connect a model.** In **Settings → Models & preferences**, add your API address, key and model ID, or sign in with an OpenAI account. No model is preselected: pick yours in the chat's model selector.
3. **Set up research recording.** The Recorder that drafts memory records needs its own API address and model, or follows the OpenAI account.
4. **Create a project.** Give it a name. In guided mode, describe the experimental readout, the data and the intended use, then review the suggested metrics; details you are unsure about can stay empty for clarification. In expert mode, define your own metrics.
5. **Start.** In the action bar at the top of **Research chat**, select **Start guided research**, review the brief and limits, and confirm once. In expert mode, describe your task in the chat or use **Auto-iterate**.

The [user guide](docs/user-guide/User-Guide.pdf) covers every page. A [small public demo](docs/DEMO.md) shows the memory and performance views without any model API.

## Research modes

| Mode | For | What the agents decide |
|---|---|---|
| **Guided research** | Experimental researchers without modeling expertise | Features, model families, training settings and debugging. They ask you only for biological and experimental facts. |
| **Expert research** | Researchers who want to direct the technical work | What you leave to them. You guide proposals, implementation and experiments in open conversation. |

Both modes use the same agents, memory and safeguards. Choose a default on first launch and set the mode independently for each project. See [research modes](docs/RESEARCH-MODES.md).

## How it works

The application implements the design described in the QSAR-Evo paper. Some names differ between the two:

| In the paper | In the application |
|---|---|
| ORCHESTRATOR agent | The agent you talk to in the research chat |
| IDEA, EXECUTE, EVALUATE, REPRODUCE, CURATOR agents | Five specialist tools, each with an independent context |
| Auto mode / Expert mode | Guided research / Expert research |
| Iteration | Round |
| Research-trace memory | Research memory: records, parents, files, revisions, human review |
| Recorder | Research recording |
| Outbox | Decisions |
| Open-world knowledge base | Knowledge library, component catalog, literature search and Skills |

Safeguards are enforced by the program, not only by prompts:

- Only ORCHESTRATOR starts specialists, and ORCHESTRATOR cannot run shell commands.
- Only a trusted EVALUATE session can record a performance point; you can also enter or retract results yourself.
- A ledger records every dispatch. A model response completing is tracked separately from a measured evaluation.
- Storage or recording failures pause research until they are repaired.

Details are in [runtime mechanisms](docs/RUNTIME-MECHANISMS.md).

## Model connections

| Connection | Use |
|---|---|
| OpenAI Chat Completions | Any compatible service, including local model servers |
| OpenAI Responses | Services that implement the Responses API |
| Anthropic Messages | Services that implement the Messages API |
| OpenAI account | Sign in instead of entering an API key |

ORCHESTRATOR and the specialists use the model you select in the chat. The Recorder uses a separately configured connection, so memory is drafted by a model session of its own. Web search uses a search API key that you enter, or the OpenAI account when that is the selected connection. See [model connections](docs/MODEL-CONNECTIONS.md) and [account connections](docs/ACCOUNT-CONNECTIONS.md).

## Data and privacy

- **Stays on your computer:** memory, decisions, knowledge and settings, in the application data folder (`%APPDATA%\QSAR-Evo\harness` on Windows, `~/Library/Application Support/QSAR-Evo/harness` on macOS, `~/.config/QSAR-Evo/harness` on Linux; set `AUTOQSAR_HOME` to change it). API keys are kept in local credential storage.
- **Sent to the model service you configure:** chat content, tool results and the files the agents read.
- **Sent to the Recorder's connection:** batches of captured activity.
- **Sent to the search service:** the search query. Page fetch reads public web pages only and refuses local and private addresses.
- **Not sent anywhere:** telemetry is off, and update checks are disabled in this build.

If your activity data are confidential, connect a locally deployed model for both the chat and the Recorder.

## Documentation

| Document | Contents |
|---|---|
| [User guide](docs/user-guide/User-Guide.pdf) | Every page of the application, with screenshots |
| [Research modes](docs/RESEARCH-MODES.md) | Guided and expert research, automatic iteration and its limits |
| [Runtime mechanisms](docs/RUNTIME-MECHANISMS.md) | What the program enforces and what is left to the agents' judgment |
| [Model connections](docs/MODEL-CONNECTIONS.md) | Adding API connections and choosing a protocol |
| [Account connections](docs/ACCOUNT-CONNECTIONS.md) | Signing in with an OpenAI account |
| [Projects and metrics](docs/PROJECTS.md) | Projects, metric definitions, the research map and performance cards |
| [Prior knowledge](docs/KNOWLEDGE-LIBRARY.md) | The shared knowledge library and how agents use it |
| [Modeling guides](docs/MODEL-CANDIDATES.md) | The three modeling guides |
| [Component catalog](docs/COMPONENT-MODE.md) | The 35 modeling components offered to guided research |
| [Research prompts](docs/RESEARCH-PROMPTS.md) | How the agent prompts are organized |
| [Demo](docs/DEMO.md) | A small public solubility demo that needs no model API |

## Development

Set up the source as described in [Getting started](#getting-started). The commands used during development:

```bash
npm start                 # run from source
npm test                  # regression tests
npm run smoke:autoqsar    # boot the full runtime without model calls
```

Project layout:

```text
src/                 Electron shell and application entry
src/autoqsar/        Agents, research store, Recorder, knowledge library, tools
src/autoqsar/ui/     The QSAR-Evo pages (memory, agents, knowledge, decisions, settings)
config/              Runtime composition and the agents' on-demand skills
recipes/             Read-only audit helpers and the solubility demo
scripts/             Build, packaging and smoke-test scripts
test/                Regression tests (node --test)
docs/                Documentation and the user guide
```

To build an installer for your own use, run `npm run dist:win`, `npm run dist:mac` or `npm run dist:linux`; the package is written to `dist/`.

## Contributing

Issues and pull requests are welcome. Before opening a pull request, run `npm test` and `npm run smoke:autoqsar`. Source text, comments and everything a model reads are written in English; Chinese appears only in the interface translation tables.

## Citation

If you use QSAR-Evo in your research, please cite the paper:

> *QSAR-Evo: A human-in-the-loop multi-agent framework for QSAR model evolution.*

The full reference will be added here when the paper is published.

## License and acknowledgements

QSAR-Evo is licensed under the [GNU Affero General Public License, version 3 only](LICENSE) (`AGPL-3.0-only`).

It is built on open-source components; their licenses are in [`third-party-licenses/`](third-party-licenses). The design of the research memory, which captures session activity through hooks and summarizes it, is based on [claude-mem](https://github.com/thedotmack/claude-mem). Optional [Zotero MCP](https://github.com/54yyyu/zotero-mcp) (MIT) is installed only on request and is not bundled or affiliated with this application.
