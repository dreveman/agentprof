---
requires: [record]
---
# Set up Google Drive for Agent Profiler

Use when the user wants to share recordings from Agent Profiler with Google
Drive. Sharing needs a Google Cloud project of the user's own. At the end, the
user pastes two values into Agent Profiler: a client ID and an API key. Neither
is secret, and there is no client secret to handle.

You can do steps 2 and 3 with `gcloud`. The user does step 4 in Google's web
console, because `gcloud` can't create this kind of OAuth client.

## 1. Agree what to create

Ask, and don't guess:

- **Google account** that will own the project. An organization can forbid new
  projects or outside sharing. If so, the user needs its administrator.
- **New or existing project.** Suggest a new one, so that nothing else depends
  on it. These APIs don't need a billing account.
- **Web address of Agent Profiler.** `https://ui.agentprof.dev` unless they host
  it themselves. Use only the scheme and host, with the port if there is one.
- **Automatic trace uploads & report deep links (optional).** Offer to set up
  automatic private uploads of recorded `.pftrace` files from the harness
  plugins (Claude Code, Codex, Muse Code, Pi) and clickable UI deep links in
  Evidence Reports. Warn that recordings can include prompts, replies, file
  paths, and tool outputs unless `AGENTPROF_CAPTURE_CONTENTS=0` is set; uploaded
  files stay private to the user’s Drive unless they share them.

Check that `gcloud` is installed and which account is active. If it's missing,
point to https://cloud.google.com/sdk/docs/install, or do everything in the web
console with the user.

```bash
gcloud --version
gcloud auth list
gcloud auth login   # only if the right account isn't active; opens a browser
```

## 2. Create the project and turn on the APIs

Project IDs are global and permanent: 6 to 30 lowercase letters, digits and
dashes. Show the user the ID before creating it.

```bash
export PROJECT_ID="agentprof-share-CHANGE-ME"
gcloud projects create "$PROJECT_ID" --name="Agent Profiler sharing"
gcloud services enable drive.googleapis.com picker.googleapis.com \
  apikeys.googleapis.com --project="$PROJECT_ID"
```

## 3. Create the API key

The key works only on the given website, and only for these two APIs.

```bash
export ORIGIN="https://ui.agentprof.dev"
gcloud services api-keys create --project="$PROJECT_ID" \
  --display-name="Agent Profiler" \
  --allowed-referrers="$ORIGIN/*" \
  --api-target=service=drive.googleapis.com \
  --api-target=service=picker.googleapis.com
KEY=$(gcloud services api-keys list --project="$PROJECT_ID" \
  --filter='displayName="Agent Profiler"' --format='value(name)' --limit=1)
gcloud services api-keys get-key-string "$KEY" --format='value(keyString)'
```

## 4. Create the OAuth client in the web console

Give the user these steps one at a time, with the project ID filled in. Google
moves things around in its console, so describe what to look for if a name
differs.

1. Open `https://console.cloud.google.com/auth/overview?project=PROJECT_ID` and
   choose **Get started**. Enter an app name, such as "Agent Profiler sharing",
   and an email address. People see both when they sign in.
2. **Audience:** choose **External**, or **Internal** to allow only people of
   the same Google Workspace organization.
3. **Data access:** add the scope `https://www.googleapis.com/auth/drive.file`
   and no other. It covers only files that a person opens or uploads with the
   app.
4. **Audience:** an external app starts in testing, where only listed test users
   can sign in. Either add everyone as a test user, or choose **Publish app**.
5. **Clients:** create a client of type **Web application**. Under **Authorized
   JavaScript origins**, add the web address from step 1, without a slash at the
   end. Leave the redirect URIs empty.
6. Copy the **client ID**. It ends with `.apps.googleusercontent.com`. Ignore the
   client secret.
7. **If the user opted in to automatic uploads or Evidence Report deep links:**
   on the same **Clients** page, create a second OAuth client of type
   **Desktop app** (for example, "Agent Profiler CLI"). Copy its **client ID**
   and **client secret**. Keeping both clients in the same Google Cloud project
   lets `ui.agentprof.dev` open traces uploaded by the CLI under `drive.file`.

## 5. Save local config and connect Agent Profiler

Have the user run the interactive setup command in a terminal **on the machine
where the coding agent runs** (works in both Bash and Zsh, keeps secrets out of
chat and shell history, and also supports pasting the redirected `127.0.0.1`
callback URL when connected over SSH):

```bash
node "$SKILL_ROOT/bin/agentprof-drive.mjs" setup
```

Or configure non-interactively (for scripts or when only saving the non-secret
Web client ID and API key):

```bash
node "$SKILL_ROOT/bin/agentprof-drive.mjs" configure \
  --web-client "<WEB_CLIENT_ID>" \
  --api-key "<API_KEY>" \
  --ui-origin "$ORIGIN"
```

If configuring automatic uploads non-interactively, add the Desktop client and
sign in (`--no-browser` skips launching a local browser on headless/SSH hosts;
paste the redirected `http://127.0.0.1:...` URL back into the terminal if the
browser runs on another machine):

```bash
node "$SKILL_ROOT/bin/agentprof-drive.mjs" configure \
  --desktop-client "<DESKTOP_CLIENT_ID>" \
  --desktop-secret "<DESKTOP_CLIENT_SECRET>" \
  --auto-upload
node "$SKILL_ROOT/bin/agentprof-drive.mjs" login --no-browser
```

Verify the end-to-end flow without asking the user to invent a test task —
offer this default, non-sensitive check (or use a trace they already have):

1. **Test automatic upload + UI deep link:** record a short, read-only prompt
   (for example, `/trace Summarize the current working directory in two sentences using ls and uname -s`),
   or upload an existing non-sensitive trace directly:
   ```bash
   node "$SKILL_ROOT/bin/agentprof-drive.mjs" upload path/to/run.pftrace
   ```
   Always include the full `https://ui.agentprof.dev/?state=...` link directly
   in your reply so the user can open it with one click.
2. **Test Evidence Report deep links and in-browser viewing (optional):** build a
   minimal report with `--drive-upload` (plus `--drive-trace-id <FILE_ID>` from
   step 1 to reuse the uploaded trace) and verify the printed `Open report in UI:`
   URL renders the report directly in `ui.agentprof.dev` without downloading and
   that its recording link opens the trace.

Print the Web client ID and API key (`AIza...` — **not** the `GOCSPX-...`
client secret) for the user to enter in the browser UI as well. In Agent
Profiler, they open the command palette with Ctrl+Shift+P (Cmd+Shift+P on a
Mac), run **Agent Profiler: Set up Google Drive**, paste the values and choose
**Test connection**. The test names the step that is wrong:

| Problem | Fix |
|---|---|
| Google shows `origin_mismatch` | Add the exact web address to the OAuth client (step 4.5) |
| Google shows `invalid_client` | Copy the client ID again |
| Google says that access is blocked | Add the account as a test user, or publish the app (step 4.4) |
| The Drive API is off | Run step 2 again |
| The API key doesn't allow this page or API | Compare the key's restrictions with step 3 |

Changes can take a few minutes to work. Don't loosen a restriction to get past an
error.

For a self-hosted Agent Profiler, the values can be in a file next to its
`index.html` instead, so that its users don't enter them. Name it
`agentprof-drive.json`:

```json
{"clientId": "123456789012-abc.apps.googleusercontent.com", "apiKey": "AIza..."}
```

## 6. Report

Tell the user the project ID, what you created in it, and which steps the test
passed. To undo everything: `gcloud projects delete "$PROJECT_ID"`. Links that
were shared with the project stop working then, but the files stay in Drive.
