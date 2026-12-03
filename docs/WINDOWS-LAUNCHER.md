# Start here (Windows)

Double-click a file, get the bench page in your browser. No PowerShell, no git, no admin rights.

## One-time setup

Each interface has a workspace folder, for example `C:\HL7-Workspace\<Interface>\`. It holds `bun.exe`, your `.env`, your `*.local.ts` specs, and the bench code in a subfolder called `hl7-bench\`.

1. Copy `hl7-bench\Tools\hl7-bench.cmd` into the workspace folder, next to `bun.exe` and `.env`.
2. Double-click it.
3. Optional: run `bun hl7-bench\launch.ts --shortcut` once. It puts a shortcut named `hl7-bench (<folder name>)` on your Desktop, including a OneDrive-redirected one.

The window that opens is the bench. Close it, or press Ctrl+C, to stop.

## What happens on each launch

1. If a newer `hl7-bench-*.zip` is waiting in the incoming folder, it asks whether to install it (see Updating).
2. If a `PortableGit-*-64-bit.7z.exe` is waiting and git is missing or older, it asks about that too (see PortableGit).
3. It prints one line saying which git it found, or that none is installed.
4. If the page is already running on the port, it just opens the browser. Otherwise it starts the page, waits until it answers, and opens the browser.

If anything goes wrong the window stays open with the message, instead of vanishing.

## Updating

Drop the new zip in `C:\HL7-Workspace\incoming\`. The zip must hold a top folder called `hl7-bench\`, which is what `git archive --prefix=hl7-bench/` makes. On the next launch:

```
New hl7-bench in incoming: hl7-bench-0.9.zip (6/7/2026 8:09:10 AM). Install it? [Y/n]
```

Press Enter to install, or `n` to skip. It asks again next time until you install it. If two zips are waiting, the newest by file date is offered.

An update replaces only the `hl7-bench` folder. Your `.env` and `*.local.ts` files are never touched, and the program refuses to create, rename or delete anything that is not an `hl7-bench`, `hl7-bench.bak-*` or `hl7-bench.new-*` folder directly inside the workspace.

The old version is kept as `hl7-bench.bak-<date>-<time>`. The two newest backups are kept, older ones are deleted. If the new version misbehaves, roll back: close the bench, rename `hl7-bench` to anything else (say `hl7-bench.bad`), rename the backup to `hl7-bench`, and launch again.

If an update fails part way, the old version is put back and the bench starts from it, with the error printed above the start-up lines.

## PortableGit

The interface folders can be kept under local git version control. The work PC has no git and you have no admin rights, so the launcher can unpack PortableGit for you. Put the self-extracting `PortableGit-*-64-bit.7z.exe` in the incoming folder. On the next launch, if `C:\HL7-Workspace\tools\PortableGit\cmd\git.exe` does not exist, or a newer PortableGit file arrived than the one recorded there, it asks `Install portable git <name>? [Y/n]`. It runs the extractor silently into a staging folder, checks that `cmd\git.exe` is there, then swaps it into `tools\PortableGit`. The previous copy is kept once as `PortableGit.bak-<date>-<time>`. Only folders named `PortableGit`, `PortableGit.new-*` and `PortableGit.bak-*` directly inside `tools\` are ever created, renamed or deleted.

Which git is used, first match wins: the executable named in `HL7_BENCH_GIT`, then `tools\PortableGit\cmd\git.exe`, then `git` on PATH. Keep the tools path free of spaces; the extractor reads its own command line.

## Settings

| Setting | Meaning |
| --- | --- |
| `HL7_BENCH_INCOMING` | Folder to look in for zips and PortableGit. Default: `incoming` next to the workspace folder. |
| `HL7_BENCH_GIT_HOME` | The `tools` folder that holds `PortableGit`. Default: `tools` next to `incoming`. |
| `HL7_BENCH_GIT` | Full path to a git executable to use instead of looking. |

## Options

Pass these after the launcher, for example `bun hl7-bench\launch.ts --port 7400`. Anything typed after `hl7-bench.cmd` is passed along too.

| Option | What it does |
| --- | --- |
| `--yes` | Install a waiting update or PortableGit without asking. Needed when there is no terminal to answer in. |
| `--no-update` | Skip the incoming folder check. |
| `--port N` | Use port N (1 to 65535) instead of 7316. |
| `--no-browser` | Start the page but do not open the browser. |
| `--shortcut` | Create the Desktop shortcut (and copy `hl7-bench.cmd` into the workspace if it is missing), then exit. |
| `--help` | Print the options. |

## Troubleshooting

**The window closes straight away.** It should not: on any error it pauses. If it still closes, open a terminal in the workspace folder and run `hl7-bench.cmd` there to read the message.

**"bun was not found".** Put `bun.exe` next to `hl7-bench.cmd`, or install bun so `bun` works in a terminal.

**"hl7-bench\launch.ts was not found".** The code is not unzipped into this folder. The zip's `hl7-bench\` folder must sit beside `hl7-bench.cmd`.

**The page did not answer within 20 seconds.** Something else may be using the port. Read the output above the message, or try `--port 7400`.

**Windows SmartScreen or "this file came from the internet" prompts.** The installer clears that mark on the files it unpacks. If you copied the zip contents by hand instead, right-click the files, Properties, Unblock, or let the next update do it.

**An update says it could not rename the folder.** Something still has files in `hl7-bench` open, usually another bench window. Close it and launch again.
