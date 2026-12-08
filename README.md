# DevAgents

![DevAgents](docs/img/devagents-portada.png)

**Run one agent or coordinate a team with reviewable results.**

[![License Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
![Windows 10/11](https://img.shields.io/badge/desktop-Windows%2010%2F11-blue)
![Version 0.1.0 beta](https://img.shields.io/badge/version-0.1.0%20beta-amber)

[Español](README.es.md) · **English**

DevAgents is a free, open-source agentic development environment for 64-bit Windows 10/11, with an engine, CLI, and MCP server that also run on Linux.

> **Documentation snapshot: 30 Nov 2026.** Build from source. The development package has been tested on the development machine, with clean-machine installation still pending. [Package report](docs/evidencia/FASE0-20261110/T4-informe-20261113.txt)

![DevAgents desktop with a project, a Direct conversation, and context controls](docs/img/readme-cabina.png)

Screenshots from the Windows debug app on 30 Nov 2026 with a sample project. The conversation and Codex turn use local test doubles. The lesson shows a guided Student lesson generated from the sample project.

| | |
| --- | --- |
| **Direct with Codex**<br>See the external agent’s activity while a turn runs.<br>[![Live Codex activity in Direct mode](docs/img/readme-directo.png)](docs/img/readme-directo.png) | **Student route**<br>Follow the map of lessons, practice, and checkpoints.<br>[![Student learning route](docs/img/readme-student-ruta.png)](docs/img/readme-student-ruta.png) |
| **Student lesson**<br>Work through a topic step by step with excerpts from the project.<br>[![Student lesson with a source excerpt](docs/img/readme-student-leccion.png)](docs/img/readme-student-leccion.png) | **Governance and budget**<br>Choose how models are routed and set an allowance for paid calls.<br>[![Governance and budget settings](docs/img/readme-gobernanza.png)](docs/img/readme-gobernanza.png) |

**Also:** [User guide](docs/USER-GUIDE.md) · [Change history](https://github.com/ItlaStudent/DevAgents/commits/main/)

The desktop interface, including Student, is available in English and Spanish. CLI help is available in English with `DEVAGENTS_LANG=en`. The CLI and MCP language limits are listed below.

## What you can do today

- **Direct** (default): chat with a model, read and edit the project, and run tools, with permissions and approvals.
- **Orchestrated**: plan an order, distribute tasks across Git spaces, and subject delivery to another vendor's audit and deterministic checks.
- **Hive**: choose several models and their roles to build and audit in parallel.
- **Best of N**: compare solutions from several providers in separate spaces.
- **DevAgents mode**: the main agent delegates independent parts to subagents.
- **APIs and local models**: register API providers and connect Ollama.
- **External agents**: use Codex, Claude Code, OpenCode, or Gemini CLI in Direct mode with live activity and an alert after 15 seconds without events. Codex can request approval during its turn through `codex app-server`.
- **Accounts and project rules**: isolated Codex and Claude Code accounts, quota rotation, and editable project rules.
- **Native MCP and CLI**: `devagents-mcp.exe` over stdio and `devagents.exe` as the CLI, with files, terminal, Git, plans, and spaces.
- **Agent browser**: inspect pages, interact with them, and manage app previews. External agents can use the integrated browser via a governed MCP bridge scoped to each order, with site approvals in the app.
- **Order graph**: see tasks, audits, parallel groups, memory, and replanning.
- **Package and diagnostics**: an installable package on the development machine and a `doctor` command to inspect the environment.
- **Updater**: notify about releases and apply on exit, with consent and no active orders.
- **Forge delivery**: prepare a branch, commit, and pull request after approval.
- **Student mode** (Settings › Student mode): study a folder or project with a topic map in its own tab, an optional placement exam, and full-screen lessons with excerpts in **In your sources**. Use practice, a lab, notes with spaced review, and a tutor. Studies are saved in the folder’s `.student/`. [User guide](docs/USER-GUIDE.md#student-mode)
- **Stop and slash commands**: Stop ended an active turn in under two seconds in the desktop E2E test. Use `/cost`, `/context`, `/todos`, and `/doctor` to check spending, context, tasks, and diagnostics.

The piece-by-piece detail, with status and evidence, is in the [capability table](#evidence-and-status-of-each-piece) and the [user guide](docs/USER-GUIDE.md).

## Install and send your first order

**There are no published binary downloads or installer today.** The following instructions are for building from source. The existing package is not a published release or a clean-machine-validated installation. [Package status](docs/evidencia/FASE0-20261110/T4-informe-20261113.txt).

Requirements: 64-bit Windows 10/11, WebView2, Git for spaces, and Zig 0.16.0 and Node.js to build. Building and running the app takes about **1.8 GiB**, measured on 23 Nov 2026 in a clean clone of the public repository: clone 0.83 GiB, build cache 0.71 GiB, and binaries 0.22 GiB, not counting the Zig and Node.js installations or the interface's `node_modules`. The full test suite also uses its own cache of about **1.3 GiB** (measured on 23 Nov 2026). [Measurement](docs/evidencia/FASE1-20261121/DV-R1-espacio.txt). The launcher warns when fewer than 3 GiB remain. These steps were checked against the launcher and build configuration; **a clean installation was not tested live in this review**. [Review details](docs/evidencia/FASE0-20261110/T10-sol-informe.txt).

1. Clone this repository and open its folder.
2. Run `DevAgents.bat`. It checks dependencies; if Zig is missing it offers a download into `toolchain\` and checks its SHA-256. If Node.js is missing it offers to install LTS through `winget`. **Installation prompts wait for your answer for 20 seconds and, with no answer, install nothing** (the default option is No); use `/nodeps` to prevent automatic dependency installation. The launcher checks/builds and opens the app on every run.
3. Choose a test project folder. Under **Settings › Providers**, add your provider, or configure a detected CLI under **External agents**. Providers or subscriptions may have their own costs.
4. Select **Direct** and an available model. Send a small first order: "Read this folder and describe its files without changing them." Review the response and permission requests before asking for changes.

Options read in the launcher are `/rebuild` (full build), `/ui` (interface only), `/nodeps` (do not install dependencies), `/devtools` (debugging), and `/limpiar` (delete cache and binaries, then exit). This is a getting-started guide, **not tested live end to end in this review**. [Launcher review](docs/evidencia/FASE0-20261110/T10-sol-informe.txt).

With Zig and Node.js ready, from the repository root:

```powershell
zig build runtime-binaries -j1
.\zig-out\bin\devagents-core.exe doctor
.\zig-out\bin\devagents-host.exe
```

Names and destinations were checked against `build.zig`; these commands were not executed in this review. [Review details](docs/evidencia/FASE0-20261110/T10-sol-informe.txt).

| File in `zig-out\bin` | Intended use |
|---|---|
| `devagents-host.exe` | Windows graphical app |
| `devagents-engine.exe` | Engine process |
| `devagents_core.dll` | Engine library |
| `devagents-core.exe` / `devagents.exe` | CLI; the latter aliases the same binary |
| `devagents-mcp.exe` | MCP server over stdio |

For MCP configuration, see the [surface and authentication matrix](docs/MCP-SURFACE-MAP.md). Connecting from a real external IDE remains **not tested live**.

### Linux (engine, CLI and MCP; beta)

**Beta: engine, CLI, and MCP; no graphical app.** In an Ubuntu 24.04 container (Docker on WSL2, no network) the engine suite passed on 17 Nov 2026: 24/24 steps, 2276/2492 tests, and 216 skipped, each with its reason (Windows-only semantics or an external CLI that is not available). A `.tar.gz` package with `devagents`, `devagents-mcp`, `key-admin`, `LICENSE`, and `NOTICE` was tested in a clean container: `--version`, `doctor`, keys in `~/.config/devagents` with 0700/0600 permissions, and MCP over stdio with 121 tools. An order with the test worker plans and dispatches, but without a real model there is no audit and delivery stays blocked ("unaudited"); **an order with a real model on Linux is not yet tested live**. Containment is partial (`posix_partial`: process group and per-process limits; without cgroup v2 delegation there is no process cap). Debian 12 is a target that has **not been measured**. No package is published. The graphical app remains Windows-only. [Linux suite](docs/evidencia/FASE0-20261110/T9-B-suite-linux-sol-4c.txt), [package](docs/evidencia/FASE0-20261110/T9-B-paquete-sol.txt), [order and MCP](docs/evidencia/FASE0-20261110/T9-B-orden-mcp-sol.txt).

## Governance

Governance in Orchestrated/Hive combines another vendor's audit, citation checks, budget, command policy, and a chained ledger. If no usable verdict is available, the order shows "unaudited" (`audit_unavailable`) and delivery is blocked. **Direct does not add that audit.** These mechanisms have code review and tests; their effectiveness without false alarms in a controlled case on the current version remains **not tested live**. [Governance guide](docs/USER-GUIDE.md).

MCP keeps permission and spending decisions in the app; its commands may require human approval. It does not have full interface parity. [MCP map](docs/MCP-SURFACE-MAP.md).

## Privacy: what leaves your machine

The app stores its data in **`%LOCALAPPDATA%\DevAgents-Angel`** by default. DevAgents API keys are encrypted with Windows DPAPI; CLI credentials are managed by each CLI. These statements come from code review, not a traffic audit.

**Local does not mean everything runs offline.** Depending on configuration and tools used:

- Messages, context, memory, and file content read by the agent may be sent to the model provider. **Orchestrated and Hive involve several models**: planner, executors, and auditors, potentially from different vendors.
- **Claude Code → Anthropic, Codex → OpenAI, and Gemini CLI → Google**; OpenCode uses the providers/models configured in that CLI. Each external tool has its own data and telemetry rules, which DevAgents does not control.
- **`web_search`** sends queries to Tavily or Brave Search when configured with a key; without that key it uses DuckDuckGo. **`web_fetch`** requests the specified public pages. The integrated browser loads pages opened by you or the agent.
- Model discovery and health checks contact providers; delivery, issues, webhooks, and notifications contact configured services. The updater checks GitHub Releases and can be disabled in Settings. The development launcher downloads dependencies.

No session upload to a DevAgents-owned server was found in the reviewed code. This **does not certify the absence of network traffic** or establish the behavior of WebView2 or third-party CLIs.

## Tests and CI

GitHub Actions runs format, secret, build, type, interface, bridge, and quick-test checks on pushes and pull requests. The full suite runs nightly. **The GitHub nightly run has been red since 21 Nov 2026**. A Windows runner without Codex lacked the sandbox group required by a profile test. This source tree records an explicit skip reason for that case and includes the failure details in the logs. The fix was exercised locally. Confirmation on a hosted nightly run is pending. [GitHub Actions](https://github.com/ItlaStudent/DevAgents/actions)

Run `zig build test` for the standard suite or `zig build test-e2e-cabina` for the build target that also runs 13 end-to-end desktop flows on Windows. The latter drives the debug WebView2 app with disposable data and local test doubles, covering startup, chat, Stop, approvals, Student, settings, and multiple windows.

## Known limitations

Everything below is still unresolved today; none of these lines is a verified feature:

- There are no published binaries or installer, and no publisher certificate: builds are from source and every update requires accepting "no verifiable signature."
- The graphical app is Windows-only; there is no Linux interface.
- An order with a real model on Linux is untested live; Debian 12 has not been measured.
- Best of N, real forge delivery, real account login and rotation, the browser tools inside WebView2 with a real model, and a complete update from a published release are untested live.
- Hive with an intentional audit failure and correction, governance without false alarms, and MCP from a real external IDE are pending walkthroughs.
- i18n of the CLI runtime and MCP descriptions is incomplete (the CLI help does answer in English with `DEVAGENTS_LANG=en`).
- An external CLI turn adds about 4–6 seconds of measured overhead in a test project with roughly 5,000 files.
- A full end-to-end run with a real local model, including browser navigation, interaction, and return of the screenshot to the model, remains unverified.
- Verification pending items and each piece's limits are in the [capability table](#evidence-and-status-of-each-piece); details of this documentation review are in the [T10 report](docs/evidencia/FASE0-20261110/T10-sol-informe.txt).

## Evidence and status of each piece

"Tested" refers to the linked, dated run on the development machine. An automated test or code review is not a live walkthrough.

| Piece | Purpose | Status and evidence |
|---|---|---|
| **Direct** (default) | Chat with one model, read and edit the project, and run tools. Does not add Orchestrated mode's audit. | Real orders are documented; this does not mean every provider was tested. [Review A1, A9 and A16](docs/evidencia/FASE0-20261110/R3-anuncio-contra-codigo-20261112.txt). |
| **Orchestrated** | Plan, distribute tasks in Git spaces, and subject delivery to another vendor's audit and deterministic checks. | Earlier walkthroughs exist and real orders delivered files to disk (CLI, 20 Nov 2026); the final current-version walkthrough with an intentional failure is pending. [Review A9 and A16](docs/evidencia/FASE0-20261110/R3-anuncio-contra-codigo-20261112.txt). |
| **Hive** | Choose several models and their roles to build and audit. | Live walkthrough on 20 Nov 2026: a real order with 4 free models from 2 vendors, file delivery verified on disk, and the semantic gate passed. An audit-failure-and-correction run is still pending. [Integral validation](docs/evidencia/FASE1-20261120/VALIDACION-INTEGRAL-20261120.txt). |
| **Best of N** | Compare solutions from several providers in separate spaces. | Built; not tested live. [Code review](docs/evidencia/FASE0-20261110/T10-sol-informe.txt). |
| **DevAgents mode** | The main agent delegates independent parts to subagents. | Evidence records two integrated subtasks; built-in delegation has one level. [Review A16–A17](docs/evidencia/FASE0-20261110/R3-anuncio-contra-codigo-20261112.txt). |
| **APIs and local models** | Register API providers and connect Ollama. | APIs used in real orders; Ollama connection tested live on 17 Nov 2026. A complete tool workflow with a real local model is pending. [Review A7 and A12](docs/evidencia/FASE0-20261110/R3-anuncio-contra-codigo-20261112.txt). |
| **External CLIs** | Run Codex, Claude Code, OpenCode, or Gemini CLI in Direct mode with live activity. Codex can request approval during a turn. | Real matrix: 9 permission combinations with Claude Code, Codex, and OpenCode; Gemini CLI lacks a verified real order. [Matrix output](docs/evidencia/FASE0-20261110/T2-matriz/matriz-1.log). |
| **Accounts and project rules** | Isolated accounts, quota rotation, and per-project rules. | Built and tested with doubles; real login and rotation not tested live. [T7 report](docs/evidencia/FASE0-20261110/T7-informe-20261113.txt). |
| **Native MCP and CLI** | `devagents-mcp.exe` over stdio; `devagents.exe` aliases `devagents-core.exe`. MCP exposes 117 tools; the CLI help answers in English with `DEVAGENTS_LANG=en`. | Protocol and tools checked through tests and a stdio client; not tested live from a real external IDE. [Surface and limits](docs/MCP-SURFACE-MAP.md), [stdio test](docs/evidencia/FASE0-20261110/QA-B-mcp-real.txt). |
| **Agent browser** | 15 tools to inspect and interact with pages. | Host and Chromium tests, plus an in-app MCP bridge walkthrough using a Codex double. A real-model browser run remains pending. [T6 report](docs/evidencia/FASE0-20261110/T6-informe-20261113.txt). |
| **Order graph** | Tasks, audits, parallel groups, memory, and replanning using engine events. | Events and rendering tested; the T8 screenshot is synthetic. [Report](docs/evidencia/FASE0-20261110/T8-eventos-y-grafo.txt), [synthetic screenshot](docs/evidencia/FASE0-20261110/T8-grafo-sintetico.png). |
| **Package and diagnostics** | Installable package on the development machine and `doctor` command. | Installation and smoke test on the development machine; clean machine and publication pending. [T4 report](docs/evidencia/FASE0-20261110/T4-informe-20261113.txt). |
| **Updater** | Notify about releases and apply on exit, with consent. | Components tested; no live complete update. There is no publisher certificate: every update requires accepting "no verifiable signature." [T5 report](docs/evidencia/FASE0-20261110/T5-informe-20261113.txt). |
| **Forge delivery** | Prepare a branch, commit, and pull request after approval. | Built; not tested live against real services. [Code review](docs/evidencia/FASE0-20261110/T10-sol-informe.txt). |

## License, contributing and support

[Apache 2.0](LICENSE). Third-party components: [NOTICE](NOTICE). Names and logos: [TRADEMARKS.md](TRADEMARKS.md).

To contribute, see [CONTRIBUTING.md](CONTRIBUTING.md) (DCO commit sign-off) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

You can provide voluntary support on **[Ko-fi](https://ko-fi.com/itlastudent)**, paying what you want (suggested: USD 5). The founder edition proposal is for the first 10,000 supporters; it unlocks no features. DevAgents is intended to remain free, without a paywall; model services may charge for usage. [Support text](docs/evidencia/FASE-X/PUB-005/textos-kofi-y-pagina-20261110.txt).
