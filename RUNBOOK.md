# Run book: change a class somebody else wrote

The guide page walks through this. This file is the same steps on paper, for
when you want to read ahead or something on the page is unclear.

## Once per PC

1. Make `C:\HL7-Workspace\incoming\` and `C:\HL7-Workspace\tools\`.
2. Put a `hl7-bench-*.zip` and `PortableGit-*-64-bit.7z.exe` (from
   git-for-windows releases) in `incoming`.
3. Make a folder per interface, e.g. `C:\HL7-Workspace\<Interface>\`, with
   `bun.exe` and a `.env` for your local IRIS (see LOCAL-LAB.md), and copy
   `hl7-bench\Tools\hl7-bench.cmd` into it. The first start unpacks the zip and
   installs git; see docs/WINDOWS-LAUNCHER.md.

## Each change

Double-click `hl7-bench.cmd` in the interface folder. The browser opens on the
tools page; choose **Guide**.

| Step | On the page | What it checks or does |
|---|---|---|
| 1. Their class and a message | Drop the Studio export (`.cls`) and one real message, or paste the message | Saved under `prod\`. Pick which class and message the change is for |
| 2. This PC's IRIS | Choose the schema category and structure | Your local IRIS must know the DocType, or every field reads empty. Missing? Export it from DEV and drop the `.xml` in step 1: it is loaded here |
| 3. Starting revision | Save revision | Records their class exactly as it came out of PROD, so later revisions show only your change |
| 4. Make the change | Open the change page | Add field changes or whole segments, Run in IRIS (before and after), check the fields that changed, Save. Writes `<Class>.modified.cls` |
| 5. Save the change | Look at what changed, write a note, Save revision | The revision history is the record of what you changed and why |
| 6. Deploy | Follow the checklist | Studio: import the modified class into DEV, compile, resend a message, check it, promote. Save a revision when it is deployed |

## History

Each interface folder is its own local git repository. The History panel lists
revisions, shows what each one changed, and can put a file back the way it was
before a revision (the file changes; nothing is saved until you save a
revision). It is plain git, so any git tool can open the folder too.

Kept out of history by the `.gitignore` written on the first revision: the
bench itself, `bun.exe`, `.env`, and every `*.hl7`. Messages carry patient
data and git keeps every version forever. Add a synthetic sample on purpose
with `git add -f`.

Never add a remote that is not your organization's own server.

## Without the page

Every step has a command; the tools page prints the exact command above each
run. The change itself: `bun hl7-bench\overlay.ts gui <Class>.cls <message>.hl7
--doctype <Category>:<Structure>`. See OVERLAY.md.
