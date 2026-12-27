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

## 5. Connect Agent Profiler

Print both values for the user. In Agent Profiler, they open the command palette
with Ctrl+Shift+P (Cmd+Shift+P on a Mac), run **Agent Profiler: Set up Google
Drive**, paste the values and choose **Test connection**. The test names the step
that is wrong:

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
