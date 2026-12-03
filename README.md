<p align="center">
  <img src="frontend/public/icons/icon-192.png" width="88" height="88" alt="">
</p>

<h1 align="center">Anemo</h1>

<p align="center">
  <b>A self-hosted AI workspace for one person. Agents that do real work in your own
  documents, tasks, calendar and computers, under permissions you set, on a server
  you own.</b>
</p>

<p align="center">
  <a href="https://hub.docker.com/r/essntl/anemo"><img alt="Docker Hub" src="https://img.shields.io/docker/pulls/essntl/anemo?logo=docker&label=Docker%20Hub"></a>
  <a href="LICENSE"><img alt="License: GPL-2.0" src="https://img.shields.io/github/license/essntl/anemo"></a>
  <a href="https://github.com/essntl/anemo/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/essntl/anemo"></a>
</p>

- **Chat and agents** on the models you choose: an API key, a local model, or your
  Claude subscription.
- **One workspace for you and them**: Markdown documents, files, tasks and a calendar.
- **You decide what they may do**: every tool call is checked on the server, and an
  agent asks before anything you haven't allowed.
- **Work that runs without you**: automations on a schedule or when something happens,
  with caps on what they spend, and one inbox for what needs you.
- **Reach beyond the browser**: your Windows and Mac computers, Claude Code jobs on
  them, voice from your Android phone, and plugins you or the assistant build.

Anemo runs on your own server (a homelab box, a NAS, ZimaOS) with Docker Compose. You
bring the models: OpenAI, Anthropic, OpenRouter, a local model in Ollama, or your Claude
Pro or Max subscription. Anemo gives them a place to work that you use too, and keeps
them inside the rules you set, so they can do real work without getting the run of your
machine.

It is built for one person who wants their assistant, notes and planning in one place
they control: one login, and your data in your own database and folders. For a second
person, run a second copy.

## What it does

**Chat and agents**

- **Chat and Agent mode.** Answers keep going through reloads and restarts. Agent mode
  adds tools: files, shell, web, a browser, documents, tasks, calendar and MCP.
- **Permissions you set**, per kind of action, from *Never* to *Fully autonomous*. Paths
  outside the workspace, settings and secrets are always refused.
- **Plans and runs you can check.** Review a plan before the agent acts, cap steps, time
  and cost, and see every run's tool calls and file changes, with one-click undo.
- **Profiles, skills and sub-agents.** Reusable agent setups, skills as slash commands
  (`/plan`, `/fact-check`, …), and sub-agents that never get more rights than their
  parent and can run on a cheaper model.
- **Memory you can see**: what it remembers is on one page to edit or delete.
- **Your choice of model**, with fallbacks and the usage and cost of every call.

**Your workspace**

- **Documents**: plain Markdown files with a rich editor, history, links between
  documents, tasks and files, and properties such as type and status. Group, pin and
  archive them, or let *Tidy up* suggest how to sort them.
- **Files**: a file manager; attach PDFs, Office files or images to a chat, and get files
  back from agents.
- **Tasks and calendar**: list and board, subtasks, repeating tasks and reminders; month,
  week, day and agenda views.
- **Projects** group chats, tasks, events, documents and files, with their own
  instructions for the assistant.
- **Home** with widgets and a daily note, a **focus timer**, **music**, your **Profile**
  (focus, tasks and day plans over time) and the **Dynamic Island**.
- **Search everything** with Ctrl+K, and **share links** to read-only copies.

**Your day**

- **Capture anything in two seconds**: N, Ctrl+K, the phone's ＋ or sharing from another
  app; one line, read without a model ("call the bank fri 14:00 !high").
- **Plan the day**: a draft that fits your tasks into the free time around your calendar
  (subscribed calendars included), by deadline, priority and estimate, without a model;
  apply it, or let the agent start from it. Re-plans move tasks instead of copying them.
- **Needs you**: what matters now, worked out by rules: deadlines at risk, follow-ups,
  clashes, meetings to prepare for, approvals. Urgent things are pushed once.
- **Hand a task to Anemo**: it works on it in the background and brings it back for
  your review.

**Automation**

- **Automations**: prompts an agent runs on a schedule, or when something happens (a
  task changes, a job ends, a file arrives, a webhook is called), with ready-made
  **recipes** to start from. Approvals are never given automatically.
- **Wake me when…**: a chat can wait for an event and carry on by itself when it comes,
  for example when a Claude Code job is done.
- **Spend you can see and cap**: tokens and cost per run and per sub-agent, 7 and 30-day
  totals, and token or cost caps per automation. Scheduled runs reuse the provider's
  prompt cache, so they cost less.
- **Scripts**: automations that run code instead of a model, written by the assistant
  and run only after you approve them.
- **Inbox and notifications**: questions, approvals, failed runs and running jobs in one
  place; push to your phone or computer (with Allow / Deny buttons), or Discord.

**Reach**

- **Your computers** (Anemo Desktop, Windows and macOS): the agent sees the screen,
  clicks, types and runs commands. Each computer has a permission profile: work folders
  where it may act freely, protected folders that always ask, and a trust level, checked
  again on the computer itself. A hotkey takes control away at once.
- **Claude Code jobs on your computers** (the **Code** page): watch them live, start and
  follow them up from anywhere, and let them continue after the usage limit resets.
- **Voice from your phone** (Anemo Voice, Android): say the wake word and what you want,
  and hear the answer.
- **Plugins**: widgets on Home and in the Island, panels and pages, agent tools,
  triggers and webhooks, and OAuth sign-in to other services. Nothing runs until you
  approve it, and the assistant can build one for you.
- **MCP servers**, **web search** through your own SearXNG, **a browser** agents use
  and you can take over, and **shell sandboxes** with no network by default.
- **Browser extension** and **on your phone and tablet** as an installable app with push:
  a tab bar and full-screen pages on a phone, a rail with side panels on a tablet, and an
  opt-in copy on the device that opens at once and reads offline. In English, Ukrainian
  and Russian.

All the details, area by area: **[docs/features.md](docs/features.md)**.

## Install

You need a Linux machine (or ZimaOS / CasaOS) with Docker Engine 25+ and the Compose plugin, and
about 2 GB of free memory.

**From source**

```bash
git clone https://github.com/essntl/anemo.git && cd anemo
cp .env.example .env
# edit .env: APP_SECRET_KEY, POSTGRES_PASSWORD, ADMIN_PASSWORD(_HASH), WORKSPACE_PATH
docker compose up -d
```

Open `http://<server>:8080` and log in. A short setup walks you through adding a model
provider. The agents' browser, the MCP host and the Claude runner are optional:
`docker compose --profile browser up -d` (or `mcp`, `claude`).

**Prebuilt images, no build**

Images for x86-64 and ARM64 are built from `main` on every change. Save
[`docker-compose.prebuilt.yml`](docker-compose.prebuilt.yml) in a folder of its own
as `docker-compose.yml`, replace every `CHANGE_ME` (the comments at the top say what goes
where), then run `docker compose pull && docker compose up -d` there and open
`http://<server>:8484`. No checkout, no build, no `.env`.

**ZimaOS / CasaOS**

Fill in the `CHANGE_ME`s in
[`deploy/zimaos/docker-compose.yml`](deploy/zimaos/docker-compose.yml), save it as
`/DATA/AppData/anemo/docker-compose.yml` from a terminal on the server, run
`docker compose up -d` in that folder and open `http://<your-zimaos-address>:8484`.
Use the terminal rather than the ZimaOS app import, which rewrites the file:
[why](docs/deployment.md#zimaos--casaos).

**The apps for your devices**

Download Anemo Desktop (Windows `.exe`, macOS `.zip`) and Anemo Voice (Android `.apk`)
from [Releases](https://github.com/essntl/anemo/releases), or build them from
[`desktop/`](desktop/README.md) and [`android/`](android/README.md). Add each device in
**Settings → Devices** and paste its token into the app:
[step by step](docs/deployment.md#anemo-desktop-and-anemo-voice).

Then: [HTTPS behind Nginx Proxy Manager](docs/deployment.md#behind-nginx-proxy-manager) ·
[backups](docs/backup.md) · [updates](docs/deployment.md#updating) ·
[more than one copy](docs/deployment.md#more-than-one-copy-on-a-server).

## Documentation

- [Features](docs/features.md): everything Anemo does, area by area
- [Deployment](docs/deployment.md): install, first-time setup, proxy, updates, services
- [Backup and restore](docs/backup.md)
- [Security and permissions](docs/security.md)
- [Claude subscription](docs/claude-code.md) · [Google AI subscription (Antigravity)](docs/antigravity.md)
- [Browser extension](extension/README.md) · [Desktop client](desktop/README.md) ·
  [Android app](android/README.md)
- [Architecture](docs/architecture.md) · [Development](docs/development.md) ·
  [Roadmap](docs/roadmap.md)

## Star history

<a href="https://star-history.com/#essntl/anemo&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=essntl/anemo&type=Date&theme=dark">
    <img alt="Star history chart" src="https://api.star-history.com/svg?repos=essntl/anemo&type=Date">
  </picture>
</a>

## Author

Made by **essntl**.

Licensed under the [GNU GPL v2](LICENSE).
