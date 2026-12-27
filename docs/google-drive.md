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

Open the recording and set up the view. Then choose **More options → Share with
Google Drive**. This uploads the recording and [what you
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

To open files that are in your Drive already, choose **More options → Open from
Google Drive**.
