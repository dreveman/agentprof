// SPDX-License-Identifier: Apache-2.0
// A simulated Google for browser checks: sign-in, the file picker, the sharing
// dialog and Drive's files. It follows the rules that matter to the UI: an app
// sees only files that a person uploaded or picked with it, and a file that
// anyone with the link can open needs only an API key.
const ID = /[\w-]+/;

export class FakeGoogle {
  files = new Map();
  requests = [];
  /** Set to make every request to Drive fail: {status, reason}. */
  problem = undefined;
  keyProblem = undefined;
  nextId = 1;

  add({name, data, owner, permissions = []}) {
    const id = `file-${this.nextId++}`;
    this.files.set(id, {id, name, data: Buffer.from(data), owner, permissions: [
      {id: 'owner', type: 'user', role: 'owner', emailAddress: owner}, ...permissions], apps: new Set([owner])});
    return id;
  }

  sharedWith(file, account) {
    return file.permissions.some(({type, emailAddress}) => type === 'anyone' || emailAddress === account);
  }

  /** `behavior` can be changed later with page.evaluate: window.fakeGoogle. */
  async install(context, behavior) {
    await context.addInitScript(behavior => {
      window.fakeGoogle ??= {signIns: 0, pickers: [], shared: [], clickedAt: -Infinity, ...behavior};
      window.addEventListener('click', () => {window.fakeGoogle.clickedAt = performance.now();}, true);
    }, behavior);
    const script = body => route => route.fulfill({contentType: 'text/javascript', body});
    await context.route('https://accounts.google.com/gsi/client', script(`(${signInScript})()`));
    await context.route('https://apis.google.com/js/api.js', script(`(${apiScript})()`));
    await context.route('https://www.googleapis.com/**', route => this.answer(route));
  }

  async answer(route) {
    const request = route.request();
    const url = new URL(request.url());
    const key = url.searchParams.get('key');
    const account = /^Bearer token-(.*)$/.exec(request.headers().authorization ?? '')?.[1];
    const json = (body, status = 200) => route.fulfill({status, contentType: 'application/json',
      headers: {'access-control-allow-origin': '*'}, body: JSON.stringify(body)});
    const fail = (status, reason) => json({error: {message: `Simulated: ${reason}`, details: [{reason}]}}, status);
    this.requests.push(`${request.method()} ${url.pathname}${key ? ' with key' : ''}`);
    if (url.pathname === '/fake/pick') {
      for (const id of url.searchParams.get('ids').split(',')) this.files.get(id)?.apps.add(url.searchParams.get('account'));
      return json({});
    }
    const problem = key ? this.keyProblem : this.problem;
    if (problem) return fail(problem.status, problem.reason);
    if (url.pathname === '/upload/drive/v3/files') {
      const body = request.postDataBuffer();
      const boundary = `--${/boundary=(.*)$/.exec(request.headers()['content-type'])[1]}`;
      const [, metadata, media] = body.toString('latin1').split(boundary);
      const {name} = JSON.parse(Buffer.from(metadata.slice(metadata.indexOf('\r\n\r\n') + 4), 'latin1').toString());
      const id = this.add({name, owner: account, data: Buffer.from(media.slice(media.indexOf('\r\n\r\n') + 4, -2), 'latin1')});
      return json({id});
    }
    const [, id, permissions] = /^\/drive\/v3\/files(?:\/([^/]+))?(\/permissions)?/.exec(url.pathname);
    if (id === undefined) return json({files: []});
    const file = ID.test(id) ? this.files.get(id) : undefined;
    const allowed = file && (account
      ? file.apps.has(account) && this.sharedWith(file, account)
      : file.permissions.some(({type}) => type === 'anyone'));
    if (!allowed) return fail(404, 'notFound');
    if (permissions) {
      if (request.method() === 'POST') {
        const permission = {id: `p${file.permissions.length}`, ...request.postDataJSON()};
        file.permissions.push(permission);
        return json(permission);
      }
      return file.owner === account ? json({permissions: file.permissions}) : fail(403, 'insufficientFilePermissions');
    }
    if (url.searchParams.get('alt') === 'media') {
      return route.fulfill({status: 200, headers: {'access-control-allow-origin': '*',
        'content-type': 'application/octet-stream'}, body: file.data});
    }
    return json({name: file.name});
  }
}

function signInScript() {
  window.google = {...window.google, accounts: {oauth2: {
    hasGrantedAllScopes: ({scope}, ...scopes) => scopes.every(wanted => scope.split(' ').includes(wanted)),
    initTokenClient: ({client_id: clientId, scope, callback, error_callback: fail}) => ({
      requestAccessToken() {
        const google = window.fakeGoogle;
        google.signIns++;
        google.clientId = clientId;
        // Browsers allow a window only shortly after a click. Playwright's own
        // calls count as clicks for navigator.userActivation, so don't use that.
        const blocked = google.blockPopups && performance.now() - google.clickedAt > 5_000;
        const type = blocked ? 'popup_failed_to_open' : google.signInError;
        setTimeout(() => type ? fail({type})
          : callback({access_token: `token-${google.account}`, expires_in: 3600, scope: google.scope ?? scope}), 20);
      },
    }),
  }}};
}

function apiScript() {
  window.gapi = {
    load: (_, config) => setTimeout(typeof config === 'function' ? config : config.callback, 5),
    drive: {share: {ShareClient: class {
      setOAuthToken() {}
      setItemIds(ids) {this.ids = ids;}
      showSettingsDialog() {window.fakeGoogle.shared.push(this.ids);}
    }}},
  };
  class DocsView {
    setMode() {return this;}
    setFileIds(ids) {this.ids = ids.split(','); return this;}
    setMimeTypes() {return this;}
    setIncludeFolders() {return this;}
    setSelectFolderEnabled() {return this;}
  }
  class PickerBuilder {
    options = {features: []};
    addView(view) {this.view = view; return this;}
    setCallback(callback) {this.callback = callback; return this;}
    enableFeature(feature) {this.options.features.push(feature); return this;}
    build() {
      return {setVisible: async () => {
        const google = window.fakeGoogle;
        const {ids = google.browse ?? []} = this.view;
        google.pickers.push({ids, ...this.options});
        const pick = google.picks?.shift() ?? 'all';
        if (pick === 'cancel') return this.callback({action: 'cancel'});
        const multiple = this.options.features.includes('multiselect');
        const picked = pick === 'first' || !multiple ? ids.slice(0, 1) : ids;
        await fetch(`https://www.googleapis.com/fake/pick?account=${google.account}&ids=${picked}`);
        this.callback({action: 'picked', docs: picked.map(id => ({id, name: id}))});
      }};
    }
  }
  for (const name of ['setAppId', 'setOAuthToken', 'setDeveloperKey', 'setOrigin', 'setTitle']) {
    PickerBuilder.prototype[name] = function(value) {this.options[name] = value; return this;};
  }
  window.google = {...window.google, picker: {DocsView, PickerBuilder, Action: {PICKED: 'picked', CANCEL: 'cancel', ERROR: 'error'},
    ViewId: {DOCS: 'docs', FOLDERS: 'folders'}, DocsViewMode: {LIST: 'list'}, Feature: {MULTISELECT_ENABLED: 'multiselect'}}};
}
