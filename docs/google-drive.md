# Set up Google Drive

Agent Profiler can use Google Drive to share recordings. It has no Google Cloud
project of its own, so you connect yours. Your files stay between you, Google and
the people you share with.

**With a coding agent:** install the [`agentprof` skill](../ai/README.md) and ask
it to "set up Google Drive for Agent Profiler". It creates most of the project
with `gcloud`, and guides you through the part that needs Google's web console.

**By hand:** follow the [same
guide](../ai/skills/dev.agentprof/workflows/agentprof/set_up_google_drive.md).

You end up with two values, a client ID and an API key. In Agent Profiler, run
**Agent Profiler: Set up Google Drive** from the command palette, paste them, and
choose **Test connection**.

- The values aren't secret: every website with Google sign-in shows its own to
  visitors. Google accepts them only from the web address that you allow.
- Agent Profiler asks only for the `drive.file` permission. It can't see files in
  your Drive that you didn't open or upload with it.
- Nothing is loaded from Google until you use this.

## Share a recording

Open the recording and set up the view. Then choose **Share with Google Drive**
in the top bar. This uploads the recording and [what you
see](investigating-agents.md#save-the-state-of-the-ui) to your Drive, and gives you
a link. Check what is in the recording first: it can contain prompts, replies,
file paths and tool output.

- **Choose who can open it** opens Google's sharing dialog for both files. People
  sign in with their Google account, and the first time they select both files in
  Google's file picker.
- **Anyone with the link** needs no Google account. This uses its own copy of the
  recording, so links that you shared with chosen people stay private.

Sharing the same recording again uploads only what you see. Earlier links keep
showing what they did. The files are in **My Drive**; delete them there to stop
sharing.

A link contains your project's client ID and API key, so the people you share
with don't have to set anything up. They are asked before Agent Profiler uses
your project.

To open files that are in your Drive already (recordings, UI states, or HTML
evidence reports), choose **Open from Google Drive** on the home page (once
configured) or **More options → Open from Google Drive**.

## Automatic trace uploads & Evidence Report deep links

During setup, the `agentprof` skill also offers **optional automatic uploads**
for local harness plugins (**Pi**, **Claude Code**, **Codex**, **Muse Code**, and **Google Antigravity**):

- Settings are stored privately in `~/.config/agentprof/drive.json` (`0600`
  permissions, honoring `XDG_CONFIG_HOME`).
- When enabled, finishing a recording uploads the `.pftrace` privately to your
  Google Drive and prints a direct `https://ui.agentprof.dev/?state=...` link
  next to the local file path. Override per run with `AGENTPROF_AUTO_UPLOAD=0`.
- Until Drive is configured, harness plugins show a one-line setup hint at
  startup. Hide it anytime with `/tracing drive dismiss` (Claude Code / Pi) or
  `tracing drive dismiss` (Codex / Muse Code / Antigravity).
- Evidence Reports use the same settings with `--drive-link`, or with
  `--drive-trace-id <id>` for a recording that is in Drive already. All [links in
  the report](evidence-reports.md#links-to-agent-profiler) then open the recording
  from there. Without Drive, readers need the file. Share the recording in Google
  Drive with the people who get the report: they can't open it otherwise. Pass
  `--drive-upload` (or run `agentprof-drive upload report.html`) to also upload
  `report.html` privately to Drive and get a `ui.agentprof.dev` URL that renders
  the interactive report directly in the browser without downloading it first
  (using the UI’s own element renderers without executing any script from the
  file).
