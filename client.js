/**
 * Browser half of the Nutstore sync bundle: the configuration page.
 *
 * The page is a plain module loaded by the GUI's module loader, so it uses
 * `React.createElement` instead of JSX and imports nothing but `react`. Every
 * button it offers becomes one POST to the Host route in `src/route.js`; the
 * Host half owns the WebDAV login, so the page only ever carries what the user
 * typed into this form.
 */

window.__ModuleLoader__.load({
  id: 'dsh-nutstore-sync',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Path the Host half owns; must match `ROUTE_SEGMENT` in `src/route.js`. */
    const ROUTE_SEGMENT = '/dsh-nutstore-sync-7341'

    /** Where the page talks to the Host, derived from the GUI's own base URI. */
    const ROUTE_PATH = (() => {
      try {
        const base = new URL(document.baseURI)
        const trimmed = base.pathname.replace(/\/index\.html$/, '/').replace(/\/+$/, '')
        return `${trimmed}${ROUTE_SEGMENT}`
      } catch {
        return ROUTE_SEGMENT
      }
    })()

    const LOCALES = {
      en: {
        title: 'Nutstore config sync',
        summary: 'Keep this profile in step across computers through a WebDAV folder.',
        tabStatus: 'Status', tabConnect: 'Connection', tabSync: 'Sync', tabSettings: 'Settings',
        refresh: 'Refresh',
        loading: 'Loading…',
        profile: 'Profile', device: 'This machine', endpoint: 'Endpoint', remoteDir: 'Remote folder',
        include: 'What travels', encrypt: 'Encrypt uploads', passphrase: 'Passphrase',
        yes: 'yes', no: 'no', connected: 'Connected', notConnected: 'Not connected',
        remoteEmpty: 'Nothing uploaded yet', remotePresent: 'Uploaded manifest',
        capturedAt: 'Captured', packages: 'Packages', selected: 'Enabled bundles',
        entries: 'Config entries', workspaces: 'Projects', redacted: 'Hidden values',
        secretRecords: 'Stored secrets', warnings: 'Warnings',
        account: 'Nutstore account', appPassword: 'Application password',
        accountHint: 'The email you sign in to Nutstore with.',
        appPasswordHint: 'Generated on the Nutstore website under Security → Third-party apps. Your login password will not work.',
        passphraseHint: 'Used to encrypt the uploaded manifest. It never leaves this machine, so enter the same one on every computer.',
        testConnection: 'Save and test', forget: 'Forget credentials',
        connecting: 'Contacting the server…', saved: 'Saved', forgotten: 'Credentials removed',
        plan: 'Compare', push: 'Upload', apply: 'Apply remote', dryRun: 'Preview changes',
        planning: 'Comparing…', pushing: 'Uploading…', applying: 'Applying…',
        result: 'Result', noChanges: 'Already in step',
        settingsUnavailable: 'This profile has no readable settings view for the plugin yet.',
        save: 'Save settings', reset: 'Reset', saving: 'Saving…',
        savedSettings: 'Settings saved', rejectedSettings: 'The settings were rejected; reload and try again',
        backend: 'Backend', backendWebdav: 'WebDAV', backendFolder: 'Local folder',
        remoteDirHint: 'Folder under the WebDAV root, created on first upload.',
        deviceNameHint: 'Shown in the other machine’s comparison. Defaults to profile@machine.',
        keepHistory: 'Manifests kept in history',
        autoCheck: 'Check on startup',
        includeBundles: 'Installed bundles', includeConfig: 'Plugin settings', includeWorkspaces: 'Projects',
        error: 'Failed',
      },
      zh: {
        title: '坚果云配置同步',
        summary: '通过 WebDAV 文件夹让这台机器的配置与其他电脑保持一致。',
        tabStatus: '状态', tabConnect: '连接', tabSync: '同步', tabSettings: '设置',
        refresh: '刷新',
        loading: '加载中…',
        profile: '档案', device: '本机', endpoint: '地址', remoteDir: '远端文件夹',
        include: '同步范围', encrypt: '上传时加密', passphrase: '口令',
        yes: '是', no: '否', connected: '已连接', notConnected: '未连接',
        remoteEmpty: '云端还没有清单', remotePresent: '云端清单',
        capturedAt: '采集于', packages: '插件包', selected: '已启用 bundle',
        entries: '配置项', workspaces: '项目', redacted: '已隐藏的值',
        secretRecords: '本机密钥', warnings: '提醒',
        account: '坚果云账号', appPassword: '应用密码',
        accountHint: '登录坚果云时使用的邮箱。',
        appPasswordHint: '在坚果云网页端「安全选项 → 第三方应用管理」生成。账号登录密码无法使用。',
        passphraseHint: '用于加密上传的清单。它只存在本机，所以每台电脑要输入同一个口令。',
        testConnection: '保存并测试', forget: '清除凭据',
        connecting: '正在连接服务器…', saved: '已保存', forgotten: '凭据已清除',
        plan: '比对差异', push: '上传本机', apply: '应用云端', dryRun: '预览改动',
        planning: '正在比对…', pushing: '正在上传…', applying: '正在应用…',
        result: '结果', noChanges: '已经一致',
        settingsUnavailable: '这个档案暂时读不到插件的设置视图。',
        save: '保存设置', reset: '重置', saving: '保存中…',
        savedSettings: '设置已保存', rejectedSettings: '设置被拒绝，请刷新后重试',
        backend: '后端', backendWebdav: 'WebDAV', backendFolder: '本地文件夹',
        remoteDirHint: 'WebDAV 根目录下的文件夹，首次上传时创建。',
        deviceNameHint: '会出现在另一台机器的比对结果里，默认是 档案@机器名。',
        keepHistory: '保留的历史清单数量',
        autoCheck: '启动时检查',
        includeBundles: '已安装的插件包', includeConfig: '插件设置', includeWorkspaces: '项目',
        error: '失败',
      },
    }

    const CSS = `
.ns-page { display:flex; flex-direction:column; gap:12px; min-width:0; color:var(--dsw-alias-label-primary); font:inherit; }
.ns-page p { margin:0; line-height:1.55; overflow-wrap:anywhere; }
.ns-tabs { display:flex; gap:4px; flex-wrap:wrap; border-bottom:.5px solid var(--dsw-alias-border-l2); }
.ns-tab { appearance:none; border:0; background:none; padding:6px 10px; font:inherit; font-size:13px; line-height:1.5; color:var(--dsw-alias-label-secondary); cursor:pointer; border-bottom:2px solid transparent; }
.ns-tab[aria-selected=true] { color:var(--dsw-alias-label-primary); border-bottom-color:var(--dsw-alias-label-primary); }
.ns-card { display:flex; flex-direction:column; gap:10px; border:.5px solid var(--dsw-alias-border-l2); border-radius:var(--dsw-radius-lg); padding:14px; min-width:0; }
.ns-row { display:flex; gap:12px; align-items:flex-start; min-width:0; }
.ns-row > .ns-key { flex:none; width:132px; font-size:13px; color:var(--dsw-alias-label-tertiary); }
.ns-row > .ns-val { flex:1 1 auto; min-width:0; font-size:13px; overflow-wrap:anywhere; }
.ns-badge { display:inline-block; padding:1px 8px; border-radius:var(--dsw-radius-sm); font-size:12px; line-height:18px; background:var(--dsw-alias-interactive-bg-hover); color:var(--dsw-alias-label-secondary); }
.ns-badge[data-on=true] { background:var(--dsw-alias-state-business-primary); color:var(--dsw-alias-bg-layer-3); }
.ns-field { display:flex; flex-direction:column; gap:6px; min-width:0; }
.ns-field-label { font-size:13px; font-weight:500; line-height:1.5; }
.ns-field-hint { margin:0; font-size:12px; line-height:1.5; color:var(--dsw-alias-label-tertiary); }
.ns-input, .ns-select { box-sizing:border-box; width:100%; height:34px; padding:0 12px; border:.5px solid var(--dsw-alias-border-l4); border-radius:var(--dsw-radius-md); background:var(--dsw-alias-bg-layer-3); color:var(--dsw-alias-label-primary); font:inherit; font-size:13px; line-height:1.5; }
.ns-input:focus-visible, .ns-select:focus-visible { outline:none; border-color:var(--dsw-alias-state-business-primary); }
.ns-input:disabled { color:var(--dsw-alias-label-tertiary); cursor:default; }
.ns-choice { display:flex; align-items:center; gap:8px; font-size:13px; min-height:28px; cursor:pointer; }
.ns-choice input { width:16px; height:16px; margin:0; flex:none; accent-color:var(--dsw-alias-button-primary-fill); }
.ns-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.ns-primary { appearance:none; border:1px solid transparent; border-radius:var(--dsw-radius-md); padding:5px 14px; font:inherit; font-size:13px; line-height:1.5; cursor:pointer; background:var(--dsw-alias-label-primary); color:var(--dsw-alias-bg-layer-3); }
.ns-second { appearance:none; border:.5px solid var(--dsw-alias-border-l4); border-radius:var(--dsw-radius-md); padding:5px 14px; font:inherit; font-size:13px; line-height:1.5; cursor:pointer; background:none; color:var(--dsw-alias-label-primary); }
.ns-primary:disabled, .ns-second:disabled { opacity:.5; cursor:default; }
.ns-msg { font-size:12px; line-height:1.5; color:var(--dsw-alias-label-secondary); }
.ns-msg[data-kind=error] { color:var(--dsw-alias-state-error-primary); }
.ns-pre { margin:0; padding:10px; border-radius:var(--dsw-radius-md); background:var(--dsw-alias-interactive-bg-hover); font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:12px; line-height:1.5; max-height:320px; overflow:auto; white-space:pre-wrap; overflow-wrap:anywhere; }
`

    /**
     * Paths that only read. Retrying one of these cannot repeat a write, so they
     * are the only calls allowed to retry after a dropped connection.
     */
    const READ_ONLY = new Set(['/status', '/settings', '/plan'])

    /** One JSON round trip to the Host half. */
    async function call(path, payload) {
      const body = JSON.stringify(payload === undefined ? {} : payload)
      // An idle page hands its next request to a socket the Host closed five
      // seconds ago, and the request dies before reaching the Host. That is worth
      // one retry for a read, but never for a write: a connection that fails after
      // the Host already applied the change would apply it twice.
      const attempts = READ_ONLY.has(path) ? 2 : 1
      let failure
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
          const response = await fetch(`${ROUTE_PATH}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body,
            cache: 'no-store',
          })
          const parsed = await response.json().catch(() => ({ ok: false, error: `HTTP ${response.status}` }))
          if (parsed.ok !== true) throw new Error(parsed.error ?? `HTTP ${response.status}`)
          return parsed.result
        } catch (error) {
          const network = error?.name === 'TypeError' || !(error instanceof Error)
          if (!network) throw error
          failure = error
          if (attempt + 1 < attempts) {
            await new Promise((resolve) => setTimeout(resolve, 200))
            continue
          }
          throw new Error(
            READ_ONLY.has(path)
              ? 'The Host did not answer this request. It may have restarted. Try again.'
              : 'The Host did not answer, so this change may not have been applied. Refresh to see the current state, then retry if needed.',
          )
        }
      }
      throw failure
    }

    /** A labelled text input. */
    function Field(props) {
      return h('label', { className: 'ns-field' },
        h('span', { className: 'ns-field-label' }, props.label),
        h('input', {
          className: 'ns-input',
          type: props.type ?? 'text',
          value: props.value ?? '',
          placeholder: props.placeholder,
          disabled: props.disabled,
          autoComplete: props.autoComplete ?? 'off',
          onChange: (event) => props.onChange(event.target.value),
        }),
        props.hint === undefined ? null : h('span', { className: 'ns-field-hint' }, props.hint))
    }

    /** A yes/no row. */
    function Fact(props) {
      return h('div', { className: 'ns-row' },
        h('span', { className: 'ns-key' }, props.label),
        h('span', { className: 'ns-val' }, props.value ?? '—'))
    }

    /** The status tab. */
    function StatusTab(props) {
      const t = props.t
      const status = props.status
      if (status === undefined) return h('p', { className: 'ns-msg' }, t('loading'))
      const counts = status.counts ?? {}
      return h(React.Fragment, null,
        h('div', { className: 'ns-card' },
          h(Fact, { label: t('profile'), value: status.profile }),
          h(Fact, { label: t('device'), value: `${status.device?.name ?? '—'} (${status.device?.id?.slice(0, 8) ?? '—'})` }),
          h('div', { className: 'ns-row' },
            h('span', { className: 'ns-key' }, t('connected')),
            h('span', { className: 'ns-val' },
              h('span', { className: 'ns-badge', 'data-on': String(status.connected === true) },
                status.connected === true ? t('connected') : t('notConnected')))),
          h(Fact, { label: t('endpoint'), value: status.endpoint }),
          h(Fact, { label: t('remoteDir'), value: status.remoteDir }),
          h(Fact, { label: t('encrypt'), value: status.encrypt === true ? t('yes') : t('no') }),
          h(Fact, { label: t('include'), value: (status.include ?? []).join(', ') })),
        h('div', { className: 'ns-card' },
          h(Fact, { label: t('packages'), value: String(counts.packages ?? 0) }),
          h(Fact, { label: t('selected'), value: String(counts.selected ?? 0) }),
          h(Fact, { label: t('entries'), value: String(counts.entries ?? 0) }),
          h(Fact, { label: t('workspaces'), value: String(counts.workspaces ?? 0) }),
          h(Fact, { label: t('redacted'), value: String(counts.redacted ?? 0) }),
          h(Fact, { label: t('secretRecords'), value: String(status.secretRecords ?? 0) })),
        h('div', { className: 'ns-card' },
          status.remote?.present === true
            ? h(React.Fragment, null,
              h(Fact, { label: t('remotePresent'), value: String(status.remote.capturedAt ?? '—') }),
              h(Fact, { label: t('device'), value: status.remote.device?.name ?? '—' }))
            : h('p', { className: 'ns-msg' }, status.remote?.error ?? t('remoteEmpty'))),
        (status.warnings ?? []).length === 0
          ? null
          : h('div', { className: 'ns-card' },
            h('span', { className: 'ns-field-label' }, t('warnings')),
            ...(status.warnings ?? []).map((warning, index) => h('p', { className: 'ns-msg', key: index }, warning))),
        h('div', { className: 'ns-actions' },
          h('button', { className: 'ns-second', type: 'button', disabled: props.busy, onClick: props.onRefresh }, t('refresh'))))
    }

    /** The connection tab: the WebDAV login and the manifest passphrase. */
    function ConnectTab(props) {
      const t = props.t
      return h('div', { className: 'ns-card' },
        h(Field, {
          label: t('account'), value: props.account, onChange: props.setAccount,
          hint: t('accountHint'), disabled: props.busy, autoComplete: 'username',
        }),
        h(Field, {
          label: t('appPassword'), type: 'password', value: props.appPassword, onChange: props.setAppPassword,
          hint: t('appPasswordHint'), disabled: props.busy, autoComplete: 'off',
        }),
        h(Field, {
          label: t('passphrase'), type: 'password', value: props.passphrase, onChange: props.setPassphrase,
          hint: t('passphraseHint'), disabled: props.busy, autoComplete: 'new-password',
        }),
        h(Field, {
          label: t('endpoint'), value: props.endpoint, onChange: props.setEndpoint,
          hint: props.status?.endpoint, disabled: props.busy,
        }),
        h('div', { className: 'ns-actions' },
          h('button', {
            className: 'ns-primary', type: 'button', disabled: props.busy,
            onClick: props.onConnect,
          }, props.busy ? t('connecting') : t('testConnection')),
          h('button', {
            className: 'ns-second', type: 'button', disabled: props.busy,
            onClick: props.onForget,
          }, t('forget'))))
    }

    /** The sync tab: compare, upload, and apply. */
    function SyncTab(props) {
      const t = props.t
      return h('div', { className: 'ns-card' },
        h('div', { className: 'ns-actions' },
          h('button', { className: 'ns-second', type: 'button', disabled: props.busy, onClick: () => props.run('plan') }, t('plan')),
          h('button', { className: 'ns-second', type: 'button', disabled: props.busy, onClick: () => props.run('push') }, t('push')),
          h('button', { className: 'ns-second', type: 'button', disabled: props.busy, onClick: () => props.run('apply-dry') }, t('dryRun')),
          h('button', { className: 'ns-primary', type: 'button', disabled: props.busy, onClick: () => props.run('apply') }, t('apply'))),
        props.busy ? h('p', { className: 'ns-msg' }, t('loading')) : null,
        props.result === undefined ? null : h(React.Fragment, null,
          h('span', { className: 'ns-field-label' }, t('result')),
          h('pre', { className: 'ns-pre' }, JSON.stringify(props.result, null, 2))))
    }

    /**
     * Settings tab: this plugin's own configuration.
     *
     * The row's native form is used when the settings service projects one. It
     * does not always: a linked bundle whose `Config` was written by hand may
     * have no namespace view, so the same fields are read and written through
     * the plugin's own route, which still ends in the settings service.
     */
    function SettingsTab(props) {
      const t = props.t
      const form = props.form
      const remote = props.remote
      const native = form !== undefined && form.state?.status === 'ready' && form.state.value !== undefined
      const value = native ? form.state.value : remote?.available === true ? remote.value : undefined
      if (value === undefined) {
        return h('div', { className: 'ns-card' },
          h('p', { className: 'ns-msg' }, t('settingsUnavailable')),
          remote?.error === undefined ? null : h('p', { className: 'ns-msg' }, remote.error))
      }
      const draft = props.draft ?? value
      const set = (key) => (next) => props.edit({ ...draft, [key]: next })
      const include = Array.isArray(draft.include) ? draft.include : []
      const toggle = (item) => (event) => {
        const next = event.target.checked ? [...include, item] : include.filter((entry) => entry !== item)
        props.edit({ ...draft, include: next })
      }
      return h('div', { className: 'ns-card' },
        h('label', { className: 'ns-field' },
          h('span', { className: 'ns-field-label' }, t('backend')),
          h('select', {
            className: 'ns-select', value: draft.backend ?? 'webdav',
            onChange: (event) => set('backend')(event.target.value),
          },
          h('option', { value: 'webdav' }, t('backendWebdav')),
          h('option', { value: 'folder' }, t('backendFolder')))),
        h(Field, { label: t('endpoint'), value: draft.endpoint ?? '', onChange: set('endpoint') }),
        h(Field, { label: t('remoteDir'), value: draft.remoteDir ?? '', onChange: set('remoteDir'), hint: t('remoteDirHint') }),
        h(Field, { label: t('device'), value: draft.deviceName ?? '', onChange: set('deviceName'), hint: t('deviceNameHint') }),
        h('div', { className: 'ns-field' },
          h('span', { className: 'ns-field-label' }, t('include')),
          h('label', { className: 'ns-choice' },
            h('input', { type: 'checkbox', checked: include.includes('bundles'), onChange: toggle('bundles') }),
            t('includeBundles')),
          h('label', { className: 'ns-choice' },
            h('input', { type: 'checkbox', checked: include.includes('config'), onChange: toggle('config') }),
            t('includeConfig')),
          h('label', { className: 'ns-choice' },
            h('input', { type: 'checkbox', checked: include.includes('workspaces'), onChange: toggle('workspaces') }),
            t('includeWorkspaces'))),
        h('label', { className: 'ns-choice' },
          h('input', { type: 'checkbox', checked: draft.encrypt !== false, onChange: (event) => set('encrypt')(event.target.checked) }),
          t('encrypt')),
        h('label', { className: 'ns-choice' },
          h('input', { type: 'checkbox', checked: draft.autoCheck === true, onChange: (event) => set('autoCheck')(event.target.checked) }),
          t('autoCheck')),
        h('label', { className: 'ns-field' },
          h('span', { className: 'ns-field-label' }, t('keepHistory')),
          h('input', {
            className: 'ns-input', type: 'number', min: '0', step: '1',
            value: String(draft.keepHistory ?? 0),
            onChange: (event) => set('keepHistory')(Number(event.target.value)),
          })),
        h('div', { className: 'ns-actions' },
          h('button', { className: 'ns-primary', type: 'button', disabled: props.busy, onClick: props.onSave },
            props.busy ? t('saving') : t('save')),
          h('button', { className: 'ns-second', type: 'button', disabled: props.busy, onClick: props.onReset }, t('reset'))))
    }

    /** Fallback translator, replaced by the locale-bound one inside `apply`. */
    let translate = (key) => key

    /** The page the Plugins screen mounts for this row. */
    function Panel(props) {
      const t = props.t ?? translate
      const [tab, setTab] = React.useState('status')
      const [status, setStatus] = React.useState(undefined)
      const [busy, setBusy] = React.useState(false)
      const [message, setMessage] = React.useState(undefined)
      const [result, setResult] = React.useState(undefined)
      const [account, setAccount] = React.useState('')
      const [appPassword, setAppPassword] = React.useState('')
      const [passphrase, setPassphrase] = React.useState('')
      const [endpoint, setEndpoint] = React.useState('')
      const [draft, setDraft] = React.useState(undefined)
      const [settings, setSettings] = React.useState(undefined)

      if (props.view === 'summary') {
        return h('p', { className: 'ns-msg' }, t('summary'))
      }

      const refresh = React.useCallback(async () => {
        setBusy(true)
        setMessage(undefined)
        try {
          const next = await call('/status')
          setStatus(next)
          setEndpoint((current) => current.length > 0 ? current : next.endpoint ?? '')
          try {
            setSettings(await call('/settings'))
          } catch (error) {
            setSettings({ available: false, error: error.message })
          }
        } catch (error) {
          setMessage({ kind: 'error', text: error.message })
        } finally {
          setBusy(false)
        }
      }, [])

      React.useEffect(() => { void refresh() }, [refresh])

      const guard = async (work) => {
        setBusy(true)
        setMessage(undefined)
        try {
          await work()
        } catch (error) {
          setMessage({ kind: 'error', text: error.message })
        } finally {
          setBusy(false)
        }
      }

      const run = (kind) => guard(async () => {
        const payload = kind === 'apply-dry' ? { dryRun: true } : undefined
        const path = kind === 'plan' ? '/plan' : kind === 'push' ? '/push' : '/apply'
        setResult(await call(path, payload))
        await refresh()
      })

      const tabs = [
        ['status', t('tabStatus')],
        ['connect', t('tabConnect')],
        ['sync', t('tabSync')],
        ['settings', t('tabSettings')],
      ]

      return h('div', { className: 'ns-page' },
        h('div', { className: 'ns-tabs', role: 'tablist' },
          ...tabs.map(([id, label]) => h('button', {
            key: id, type: 'button', role: 'tab', className: 'ns-tab',
            'aria-selected': String(tab === id),
            onClick: () => setTab(id),
          }, label))),
        tab === 'status'
          ? h(StatusTab, { t, status, busy, onRefresh: refresh })
          : tab === 'connect'
            ? h(ConnectTab, {
              t, busy, status, account, appPassword, passphrase, endpoint,
              setAccount, setAppPassword, setPassphrase, setEndpoint,
              onConnect: () => guard(async () => {
                await call('/connect', { account, appPassword, passphrase, endpoint })
                setAppPassword('')
                setPassphrase('')
                setMessage({ kind: 'ok', text: t('saved') })
                await refresh()
              }),
              onForget: () => guard(async () => {
                await call('/forget')
                setMessage({ kind: 'ok', text: t('forgotten') })
                await refresh()
              }),
            })
            : tab === 'sync'
              ? h(SyncTab, { t, busy, result, run })
              : h(SettingsTab, {
                t, busy, form: props.form, remote: settings, draft,
                edit: (next) => setDraft(next),
                onReset: () => setDraft(undefined),
                onSave: () => guard(async () => {
                  const nativeForm = props.form !== undefined && props.form.state?.status === 'ready'
                  const base = (nativeForm ? props.form.state.value : settings?.value) ?? {}
                  const next = draft ?? base
                  const patch = {}
                  for (const key of Object.keys(next)) {
                    if (JSON.stringify(next[key]) !== JSON.stringify(base[key])) patch[key] = next[key]
                  }
                  if (Object.keys(patch).length === 0) {
                    setMessage({ kind: 'ok', text: t('noChanges') })
                    return
                  }
                  let accepted
                  if (nativeForm) {
                    const ops = Object.keys(patch).map((key) => ({ op: 'set', path: [key], value: patch[key] }))
                    accepted = await props.form.mutate(ops, props.form.state.revision)
                  } else {
                    const answer = await call('/settings', { patch, revision: settings?.revision })
                    accepted = answer.accepted !== false
                  }
                  if (accepted !== true) {
                    setMessage({ kind: 'error', text: t('rejectedSettings') })
                    return
                  }
                  setDraft(undefined)
                  setMessage({ kind: 'ok', text: t('savedSettings') })
                  await refresh()
                }),
              }),
        message === undefined
          ? null
          : h('p', { className: 'ns-msg', 'data-kind': message.kind === 'error' ? 'error' : undefined }, message.text))
    }

    return {
      name: 'dsh-nutstore-sync-client',
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register('nutstoreSync', LOCALES), 'nutstore-sync: dictionaries')
        // `bind` rather than reading props.t: the nav label is rendered by the
        // shell, which never hands a section registrant its own translator.
        const t = ctx.locale.bind('nutstoreSync')
        translate = t
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.nutstoreSync = 'true'
          style.textContent = CSS
          document.head.append(style)
          return () => style.remove()
        }, 'nutstore-sync: styles')
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: 'dsh-nutstore-sync#dsh-nutstore-sync',
          locale: 'nutstoreSync',
        }, Panel))
        // A page of its own in Settings, so the entry is reachable without
        // hunting through Plugins → this bundle → this row. `slots.inject` is
        // already the probe: on a host that never declares `settings.section`
        // the callback simply never runs.
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'nutstore-sync',
          order: 40,
          label: () => t('title'),
          locale: 'nutstoreSync',
        }, Panel))
      },
    }
  },
})
