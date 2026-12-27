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
