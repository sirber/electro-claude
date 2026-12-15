# AGENTS.md

This file is for coding agents that work on Electro Claude. It lists the facts about this project that the code does not show, and the traps that earlier work found. Read `README.md` first for the purpose of the app and its folder layout.

## Commands

| Command                | What it does                                                            |
| ---------------------- | ----------------------------------------------------------------------- |
| `bun install`          | Installs the dependencies.                                              |
| `just dev`             | Builds, starts Electron, and rebuilds when a file in `src/` changes.   |
| `just typecheck`       | Runs `tsc --noEmit`. Run it before each commit.                         |
| `just test`            | Runs the unit tests with `bun test`. Run it before each commit.        |
| `just build`           | Bundles `src/` into `dist/` with `scripts/build.ts`.                   |
| `just dist-linux`      | Makes the AppImage in `release/`.                                       |

The unit tests cover the pure logic (see "Unit tests"). Test everything else in the running app (see "Test in the app").

## Work rules

- Make each change on its own branch and open a pull request against `main`. Do not push to `main`.
- When a pull request implements a GitHub issue, write `Closes #<number>` in its description, so that the issue closes when the pull request merges. If the pull request leaves a part of the issue undone, open a new issue for that part first.
- When a change depends on an open pull request, stack it: make the branch from that pull request's branch and set it as the base.
- Copilot reviews the pull requests. Reply to each review comment and resolve the thread after the fix is pushed.
- The interface text is in French. Code, comments, commit messages and pull request text are in English.

## Build traps

- Bun replaces `__dirname` with the path of the source file at build time. In the main process, find files with `app.getAppPath()` (for example `path.join(app.getAppPath(), 'dist/preload/preload.js')`), never with `__dirname`.
- `just build` deletes `dist/` before it builds. The dev window watches `dist/renderer` to reload, and the deletion stops that watch. `scripts/dev.ts` restarts Electron after a full rebuild, so this is only a problem when you run `just build` beside a running dev window. Reload or restart that window yourself.
- Bun can block the Electron download script during `bun install`. If `node_modules/electron/dist` is missing, run `bun pm trust electron` or `node node_modules/electron/install.js`.
- React, react-markdown and the other interface libraries are in `devDependencies` on purpose. The bundle contains them, so electron-builder packages no `node_modules`.
- The main process deletes `ELECTRON_RUN_AS_NODE` from the environment of the `claude` process. Keep that.

## The Claude CLI protocol

The app starts one `claude` process for each open conversation, in `src/main/claude.ts`:

```sh
claude -p --input-format stream-json --output-format stream-json --verbose \
  --include-partial-messages --permission-prompt-tool stdio \
  --allow-dangerously-skip-permissions --permission-mode <mode> [--model <m>] [--effort <e>] [--resume <session id>]
```

- Each line on stdin and stdout is one JSON object. The process stays open between turns.
- A user message is `{"type":"user","message":{"role":"user","content":...}}`. Content is a string, or an array of `image` and `text` blocks.
- The app sends `{"type":"control_request","request_id":...,"request":{"subtype":"initialize"}}` first. The answer has the models, the slash commands, the account and the current permission mode.
- Other control requests from the app: `interrupt`, `set_model`, `set_permission_mode`, `get_usage`, `get_context_usage`.
- `get_context_usage` works on a live process and costs no model turn. The answer has `totalTokens`, `maxTokens`, `percentage` and `model` (and `categories`). `src/shared/usage.ts` (`parseContextUsage`) reads it. The agent map asks for it every 2 seconds while it is open. With no live process, the map shows no token count for the main agent.
- `get_usage` gives the plan limits and costs no model turn. The answer has `rate_limits_available` and `rate_limits.limits`, a list of windows (`weekly_all`, and `weekly_scoped` with `scope.model.display_name`). Each window has `percent` (used), `resets_at` and `severity`. `src/shared/usage.ts` reads it. The sidebar shows the part that is used (100 % means nothing is left), and the app refreshes it every 10 minutes, on window focus and after each turn.
- A permission question arrives as a `control_request` with subtype `can_use_tool`. Answer with `{"type":"control_response","response":{"subtype":"success","request_id":...,"response":{"behavior":"allow","updatedInput":...}}}`, or `"behavior":"deny"` with a `message`. `AskUserQuestion` gets its answers in `updatedInput.answers`.
- Answer every other control request from the CLI with `"subtype":"error"`. A request without an answer blocks the turn.
- `stream_event` lines carry the partial text. A `stream_event` with a `parent_tool_use_id` belongs to a subagent, and the app ignores it (the CLI sent none in the recorded runs).
- The output of a local command, such as `/usage`, comes as an `assistant` message with `"model":"<synthetic>"`. Its text uses line breaks and aligned columns, so the app shows it as preformatted text, not Markdown.
- A `result` line ends each turn. It has the cost and the duration.

## Subagents

All of this comes from real runs of CLI 2.1.347. The recordings are in `tests/fixtures/subagent/` (long texts cut).

- The app starts the CLI with `--forward-subagent-text`. Then the `assistant` and `user` messages of a subagent come on stdout with `parent_tool_use_id` (the id of the `Agent` tool call) and `agent_id`. The reducer puts them in the `children` of that tool block, and not in the main chat. A subagent that starts another one gets the same treatment (not recorded yet, so only a hand-written test covers it).
- The `user` message with a text is the prompt of the subagent. It is the `input.prompt` of the call, so the app drops it.
- `system` events: `task_started` (`task_id` is the `agent_id`, with `tool_use_id` and `description`), `task_progress` (`description` is a short text such as `Reading <file>`, and `last_tool_name`), `task_updated` (`patch.status`) and `task_notification` (`status`). The reducer uses them for the `running` and `activity` fields of the `Agent` block.
- The `task_started` event has `spawn_depth` and `written_at`. `task_progress` and `task_notification` have `usage` (`total_tokens`, `tool_uses`, `duration_ms`). `task_updated` has `patch.end_time` (epoch ms). The reducer keeps them in `ConvState.agents`, and the agent map (`AgentMap.tsx`, the button under the prompt) shows them. A click on a subagent in the map opens its card in the chat. At `_exit`, the agents that still run get the status `killed`.
- In the app's mode, the CLI started the subagent in the background every time (`is_backgrounded: true`). The `Agent` call returns at once with a text that starts with "Async agent launched". The `result` of the main turn can come while the subagent still works, and its messages come after. A new turn starts when it ends. So `running` stays true after a `result`, and only `task_updated`, `task_notification` or the end of the process (`_exit`) clear it.
- A `can_use_tool` request from a subagent has `agent_id` in the `request`. The main agent has none. The `result` of a turn clears only the requests of the main agent, because a background subagent can still wait for an answer. The permission card says which subagent asks.
- A subagent ends with a call to a tool named `SubagentHandback`. Its `input.message` is the final report, and the app shows it as text.
- On disk, the transcript of a subagent is `<project>/<session id>/subagents/agent-<id>.jsonl`, with `agent-<id>.meta.json` beside it. The meta file has the `toolUseId` of the `Agent` call. `loadHistory` reads them. The `running` flag of a saved file is cleared when the conversation opens (`clearRunning`). `watchHistory` does not watch these deeper files.

## Permission modes

- In print mode (`-p`), the CLI starts in `default` mode. That mode asks before most commands. The interactive CLI starts in `auto` mode when the model supports it. This difference made the first version of the app ask before every command.
- The app mode `cli` copies the terminal. `src/main/settings.ts` resolves it: `permissions.defaultMode` from the settings, else `auto` when the model supports it, else `default`.
- The CLI merges the settings in this order, and a later file wins: `~/.claude/settings.json`, then `<cwd>/.claude/settings.json`, then `<cwd>/.claude/settings.local.json`. `CLAUDE_CONFIG_DIR` replaces `~/.claude`.
- The effort for each model is in `modelSettings.<model id>.effortLevel`. The default model can come from the `model` setting.
- Resolve the mode, the model and the effort for the conversation's folder and model, never for the home folder.

## Sessions and transcripts

- The CLI saves each session in `~/.claude/projects/<folder path with / replaced by ->/<session id>.jsonl`. Use the `cwd` field of the records, because the folder name cannot be decoded.
- `--resume <id>` keeps the same session id and appends to the same file.
- A session belongs to its folder. The app locks the working folder after the first message.
- Useful record types: `user`, `assistant`, `system` with subtype `local_command` (the text is in `<local-command-stdout>` tags), `ai-title`, `custom-title`. Skip records with `isSidechain` (subagents) or `isMeta`. A typed slash command is a `user` record with `<command-name>` tags.
- One assistant message can span several records with the same `message.id`. A `tool_result` is in a later `user` record and points to its `tool_use` by id.
- The app watches `~/.claude/projects` (`watchHistory`). When the terminal adds messages to a conversation that is open in the app, the app shows them and stops its own idle process, so that the next message resumes the session with the terminal's turns.
- The app never changes or deletes the transcript files.

## Unit tests

- The tests are in `tests/`, one file for each module: `reducer.test.ts`, `history.test.ts`, `settings.test.ts` and `store.test.ts`. They use `bun:test`. Run them with `just test`.
- The CI workflow (`.github/workflows/ci.yml`) runs the type check and the tests on Linux for each pull request and each push to `main`. The release workflow runs them first, and the build jobs do not start when a test fails.
- A test must not call the Claude API, and must not read or write `~/.claude` or `~/.config/Electro Claude`. Give the code under test a temporary folder: set `CLAUDE_CONFIG_DIR` with `setEnv`, and make folders with `tmpDir` (both in `tests/helpers.ts`). Call `cleanupTmp` in `afterEach`.
- The fixtures are written in the test files, as the objects that the CLI sends or saves. When the CLI protocol changes, record a real run and copy the lines that matter. Remove the account data, the paths and the long tool results first:

  ```sh
  cd "$(mktemp -d)" && claude -p "say hi" --model haiku --verbose \
    --output-format stream-json --include-partial-messages > events.jsonl
  ```

  A session file is `~/.claude/projects/<folder>/<session id>.jsonl`.
- Add a test with each fix of a bug in the reducer, the history reader or the settings. Write the test first, and check that it fails without the fix.

## Test in the app

- Start a test instance with its own data folder and debug port, so that it does not touch the real conversations or local storage:

  ```sh
  ./node_modules/.bin/electron . --user-data-dir=/tmp/electro-test --remote-debugging-port=9223
  ```

  All instances without `--user-data-dir` share `~/.config/Electro Claude`. Earlier tests wrote a default model and a temporary working folder into the user's real local storage, and a migration had to remove them.
- Do not restart or reload a window that you did not start. The user can have Claude tasks running in it.
- Use a temporary folder as the working folder of test conversations. Pick `haiku` in the model menu to make test turns fast.
- Drive the page through the Chrome DevTools Protocol on the debug port. To type into the message box, set the value with the native setter and send an `input` event, then a `keydown` event for Enter. A plain `value` change does not reach React.
- To stop a test instance, match its `--user-data-dir`. A `pkill -f` pattern can match the shell that runs it. Write the first letter in brackets, for example `pkill -f "[u]ser-data-dir=/tmp/electro-test"`.

## Release

- `.github/workflows/release.yml` builds Linux, Windows and macOS in parallel when a release is published, and attaches the files to it.
- The macOS job runs on `macos-26-intel`. The Apple Silicon runners often had no free capacity, and GitHub cancelled the waiting job. electron-builder builds the arm64 app on Intel too.
- A manual run takes `tag` and `target` inputs. Use it to build one platform again for a release that exists.
- An AppImage contains its icon, but a Linux file manager does not show it. The icon appears after desktop integration (Gear Lever or AppImageLauncher).
- Do not use the official Claude logo for the app icon. It is an Anthropic trademark, and the releases are public.
