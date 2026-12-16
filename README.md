# Electro Claude

Electro Claude is a desktop chat app for Claude. It uses Electron for the window, React for the interface, and Bun to install, bundle and run the scripts. The app does not call the Claude API directly. It starts the Claude Code CLI (`claude`) and talks to it in stream-json mode, so it uses your Claude Code login, settings, skills, MCP servers and `CLAUDE.md` files.

![The Electro Claude window with a new, empty conversation](docs/screenshot.png)

## What it does

- Streams the replies of Claude as Markdown, with code highlighting.
- Shows each tool call (Bash, Read, Edit, Write and others) with its input and its result.
- Shows the work of subagents (their messages and tool calls) in a panel in the card of the `Agent` call, live and in a session that you reopen. A subagent in the background shows what it does now. The button "N agents" under the prompt opens the agent map: the main agent with its model and context size, and each subagent with its status, time, tools and tokens.
- Asks you before Claude uses a tool, unless the permission mode allows it. You can allow once, allow always, or refuse.
- Answers the questions of Claude (`AskUserQuestion`) and approves plans (`ExitPlanMode`).
- Lets you choose the model, the effort level, the permission mode and the working folder.
- Accepts images that you paste or drop into the message box.
- Completes slash commands when you type `/`.
- Shows the part of your plan limits that is used, from 0 % to 100 % (all models, and each model that has its own limit), under the list of conversations. The numbers come from the CLI and cost no model turn.
- Lists all Claude Code sessions of this computer in the sidebar, including the sessions that you started in the terminal. Click one to read it and continue it.

## Requirements

- [Bun](https://bun.sh) 1.2 or later.
- [Claude Code](https://docs.claude.com/en/docs/claude-code) installed and logged in. Run `claude` once in a terminal to log in.
- [just](https://github.com/casey/just), if you want to use the tasks of the `justfile`.

If the app cannot find `claude`, set the `CLAUDE_PATH` environment variable to the full path of the executable.

## Run it

```sh
bun install
just dev
```

`just dev` builds the app, starts Electron, and rebuilds when you change a file in `src/`. A change in the interface reloads the window. A change in the main process restarts Electron.

If Bun blocks the Electron download during `bun install`, run `bun pm trust electron`.

## Test

```sh
just test
```

The unit tests are in `tests/`. They run with `bun test`, use no account and no network, and never touch `~/.claude`. A pull request runs them on Linux (`.github/workflows/ci.yml`). A release runs them before it builds the binaries. See `AGENTS.md` for how to write a test and record a fixture.

## Build a binary

| Command           | Output in `release/`                | Where it runs        |
| ----------------- | ----------------------------------- | -------------------- |
| `just dist-linux` | `.AppImage`, `.deb` and `.rpm` files | Linux (the `.rpm` needs `rpmbuild`) |
| `just dist-win`   | One portable `.exe` file            | Windows, or Linux with Wine |
| `just dist-mac`   | `.dmg` for arm64 and x64            | macOS only           |
| `just dist`       | The targets of the current system   | Any                  |

On Linux, install a package like this:

```
sudo apt install ./electro-claude-<version>-linux-amd64.deb       # Debian, Ubuntu
sudo dnf install ./electro-claude-<version>-linux-x86_64.rpm      # Fedora
```

To build the `.rpm` on Fedora, install `rpm-build` first (`sudo dnf install rpm-build`). On Debian or Ubuntu, install `rpm` (`sudo apt install rpm`).

The binaries are not signed. On macOS, right-click the app and select Open the first time.

## Release

The workflow in `.github/workflows/release.yml` starts when you publish a GitHub release. It builds the three platforms and attaches the files to the release. It takes the version from the tag, so a tag `v0.2.0` gives version `0.2.0`. You can also start the workflow by hand from the Actions tab. The files are then kept as workflow artifacts.

## How it works

The main process starts one `claude` process for each open conversation, with these options:

```sh
claude -p --input-format stream-json --output-format stream-json --verbose \
  --include-partial-messages --permission-prompt-tool stdio --permission-mode <mode>
```

Each message that you send goes to the standard input of the process as one JSON line. The process stays open between messages. Permission requests, interruptions and model changes use control messages on the same channel. When you reopen a conversation later, the app starts the CLI again with `--resume <session id>`.

The app saves its conversations as JSON files in the Electron user data folder. On Linux, this folder is `~/.config/Electro Claude/conversations`. The sidebar also reads the Claude Code session files in `~/.claude/projects`. The app never changes or deletes these files.

| Folder         | Content                                                      |
| -------------- | ------------------------------------------------------------ |
| `src/main`     | Electron main process: window, CLI sessions, storage, history |
| `src/preload`  | The API that the interface can call                          |
| `src/renderer` | React interface                                              |
| `src/shared`   | Types used by both sides                                     |
| `scripts`      | Build and development scripts for Bun                        |
