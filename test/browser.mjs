import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

import { diffHunks } from '../lib/diff.js'

// Use the host checkout's browser dependencies without adding a build step to the plugin.
const hostRequire = createRequire(process.env.DSH_ROOT
  ? join(resolve(process.env.DSH_ROOT), 'apps/web/package.json')
  : import.meta.url)
const { chromium } = hostRequire('playwright')
const project = fileURLToPath(new URL('../', import.meta.url))
const assets = {
  '/react.js': join(dirname(hostRequire.resolve('react/package.json')), 'umd/react.development.js'),
  '/react-dom.js': join(dirname(hostRequire.resolve('react-dom/package.json')), 'umd/react-dom.development.js'),
  '/client.js': join(project, 'lib/client.js'),
}
const screenshots = process.env.BROWSER_SCREENSHOT_DIR
if (screenshots) await mkdir(screenshots, { recursive: true })

// All workspace/model responses below are test fixtures, not a live DSH session.
const root = '/fixture/project'
const path = `${root}/AGENTS.md`
const nestedPath = `${root}/sub/AGENTS.md`
const globalPath = '/fixture/home/.dsh/AGENTS.md'
const globalContent = '# Global rules\nUse concise explanations.\n'
const backup = `${path}.bak-20260101-000000`
let content = 'project rules\n'
let version = 'v1'
let saveCalls = 0
let rollbackPayload
let holdDiff = false
const pageErrors = []
const scope = (path, display, kind = 'project') => ({ path, display, name: 'AGENTS.md', kind, exists: true, bytes: 14 })
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  if (assets[url.pathname]) {
    res.setHeader('content-type', 'application/javascript')
    res.end(await readFile(assets[url.pathname])); return
  }
  if (url.pathname === '/') {
    const language = url.searchParams.get('lang') === 'zh' ? 'zh' : 'en'
    res.setHeader('content-type', 'text/html')
    res.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{--dsw-alias-label-primary:#202020;--dsw-alias-label-secondary:#555;--dsw-alias-label-tertiary:#666;--dsw-alias-bg-base:#fff;}body{margin:0;background:var(--dsw-alias-bg-base,#fff)}.gY7AlW_options{background:var(--dsw-alias-bg-layer-2,#f3f4f6);box-sizing:border-box;width:100%;max-width:1000px;margin-inline:auto;padding:24px}</style></head><body><div class="gY7AlW_options"><div id="root"></div></div><script src="/react.js"></script><script src="/react-dom.js"></script><script>window.__ModuleLoader__={load({factory}){window.plugin=factory(()=>React)}};</script><script src="/client.js"></script><script>let Section;plugin.apply({effect:fn=>fn(),locale:{register(){},bind:()=>key=>plugin.DICTS.${language}[key]||key},slots:{inject:(_s,fn)=>fn(),register:(_s,C)=>Section=C}});window.mountDesk=()=>{window.deskRoot=ReactDOM.createRoot(document.getElementById('root'));window.deskRoot.render(React.createElement(Section))};window.mountDesk();</script></body></html>`)
    return
  }
  res.setHeader('content-type', 'application/json')
  let body
  if (req.method === 'POST') {
    let text = ''
    for await (const chunk of req) text += chunk
    body = JSON.parse(text)
  }
  const file = () => ({ path, exists: true, content, version, bytes: Buffer.byteLength(content) })
  let data
  switch (url.pathname.replace('/api/agents-desk', '')) {
    case '/workspaces': data = { workspaces: [{ id: 'w', path: root, title: 'Fixture' }], defaultCwd: root }; break
    case '/health': data = { version: '0.2.0', capabilities: { fs: true, llm: true, agentDefaultModel: true } }; break
    case '/scopes': data = { scopes: [scope(globalPath, '$DSH_HOME/AGENTS.md', 'user-global'), scope(path, 'AGENTS.md'), scope(nestedPath, 'sub/AGENTS.md', 'subdir')] }; break
    case '/chain': data = { budget: { limit: 65536, used: 500, remaining: 65036 }, rows: [{ ...scope(globalPath, '$DSH_HOME/AGENTS.md'), status: 'loaded', included: 100 }, { ...scope(path, 'AGENTS.md'), status: 'loaded', included: 14 }], dynamic: [{ ...scope(nestedPath, 'sub/AGENTS.md', 'subdir'), status: 'dynamic' }], assumptions: { source: 'defaults' } }; break
    case '/file':
      if (req.method === 'POST') {
        saveCalls += 1
        assert.equal(body.version, version)
        content = body.content; version += '-saved'; data = { ok: true, version, bytes: Buffer.byteLength(content) }
      } else data = url.searchParams.get('path') === globalPath
        ? { path: globalPath, exists: true, content: globalContent, version: 'global-v1', bytes: Buffer.byteLength(globalContent) }
        : { ...file(), path: url.searchParams.get('path') }
      break
    case '/history': data = { backups: [{ backup, name: backup.split('/').pop(), at: '2026-01-01T00:00:00Z', bytes: 10, source: 'save' }] }; break
    case '/history/diff':
      if (holdDiff) return
      data = { path, backup, hunks: [] }; break
    case '/rollback':
      rollbackPayload = body
      content = 'restored rules\n'; version = 'v2'; data = { ok: true, content, version, bytes: Buffer.byteLength(content) }; break
    case '/generate': {
      if (body.path === globalPath) {
        const draft = `${globalContent}Keep guidance reusable.\n`
        data = { scope: 'user-global', target: { path: globalPath, content: globalContent, version: 'global-v1' }, draft, hunks: diffHunks(globalContent, draft), facts: [] }
        break
      }
      const lines = content.split('\n'); lines[lines.length - 2] = 'changed rule'
      const draft = lines.join('\n')
      data = { target: file(), draft, hunks: diffHunks(content, draft), facts: ['test fixture'], model: { provider: 'fixture', model: 'fixture' } }
      break
    }
    default: res.statusCode = 404; data = { error: 'fixture route not found' }
  }
  res.end(JSON.stringify(data))
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1100, height: 1000 } })
page.setDefaultTimeout(6000)
page.on('pageerror', error => pageErrors.push(error.message))
const origin = `http://127.0.0.1:${server.address().port}`
try {
  await page.goto(origin)
  await page.getByRole('tab', { name: 'Editor', exact: true }).waitFor()
  await page.getByRole('textbox').waitFor()
  await page.getByRole('textbox').fill('Unsaved cross-tab draft\n')
  await page.getByRole('tab', { name: /Effective chain/ }).click()
  await page.getByRole('tab', { name: 'Editor', exact: true }).click()
  assert.equal(await page.getByRole('textbox').inputValue(), 'Unsaved cross-tab draft\n')
  await page.getByRole('button', { name: 'Preview', exact: true }).click()
  await page.locator('article.markdown').getByText('Unsaved cross-tab draft', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.getByRole('button', { name: 'Select a file', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Filter files', exact: true }).fill('$DSH_HOME')
  await page.getByRole('button', { name: /\$DSH_HOME\/AGENTS.md/ }).click()
  await page.getByRole('alertdialog').waitFor()
  assert.equal(await page.getByRole('alertdialog').evaluate(el => el.open), true)
  await page.keyboard.press('Control+s')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }).click()
  assert.equal(saveCalls, 0, 'keyboard save must not write behind a confirmation dialog')
  assert.equal(await page.getByRole('textbox').inputValue(), 'Unsaved cross-tab draft\n')
  await page.getByRole('button', { name: 'Discard changes', exact: true }).click()
  console.log('PASS tabs, preview, file filtering and modal cancellation preserve unsaved edits')

  const fileReads = '**/api/agents-desk/file?*'
  let readsAfterRollback = 0
  await page.route(fileReads, route => {
    readsAfterRollback += 1
    return route.fulfill({ status: 503, json: { error: 'read unavailable' } })
  })
  await page.getByRole('tab', { name: /history/i }).click()
  await page.getByRole('button', { name: 'Roll back', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Roll back', exact: true }).click()
  await page.getByRole('tab', { name: 'Editor', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('textarea')?.value === 'restored rules\n')
  assert.equal(rollbackPayload.version, 'v1', 'rollback must send the editor version')
  assert.equal(readsAfterRollback, 0, 'the rollback response must supply the saved snapshot')
  await page.unroute(fileReads)
  console.log('PASS browser rollback sends the editor version and uses the committed snapshot')

  await page.getByRole('tab', { name: /history/i }).click()
  holdDiff = true
  await page.getByRole('button', { name: 'View diff', exact: true }).click()
  await page.getByText('Computing the diff…', { exact: true }).waitFor()
  await page.getByRole('tabpanel').getByRole('button', { name: 'Close', exact: true }).click()
  assert.equal(await page.getByText('Computing the diff…', { exact: true }).count(), 0, 'closing a pending diff must clear its loading state')
  holdDiff = false
  console.log('PASS browser closes pending diff')

  await page.getByRole('tab', { name: 'Editor', exact: true }).click()
  content = 'rule\n'.repeat(150_000)
  version = 'large-v1'
  await page.getByRole('button', { name: 'Reload', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('textarea')?.value.length === 750000)
  await page.getByRole('button', { name: 'Draft with model', exact: true }).click()
  await page.getByRole('button', { name: 'Apply selected', exact: true }).click({ timeout: 20_000 })
  await page.waitForFunction(() => document.querySelector('textarea')?.value.endsWith('changed rule\n'))
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByText('Saved', { exact: true }).waitFor()
  assert.ok(content.endsWith('changed rule\n'))
  assert.deepEqual(pageErrors, [])
  console.log('PASS browser applies and saves a 150,000-line proposal without errors')
  content = 'project rules\n'
  version = 'small-v1'
  await page.getByRole('button', { name: 'Reload', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('textarea')?.value === 'project rules\n')
  await page.setViewportSize({ width: 390, height: 844 })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  assert.deepEqual(pageErrors, [])
  console.log('PASS mobile layout has no horizontal overflow')

  await page.getByRole('button', { name: 'Select a file', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Filter files', exact: true }).fill('$DSH_HOME')
  await page.getByRole('button', { name: /\$DSH_HOME\/AGENTS.md/ }).click()
  await page.waitForFunction(() => document.querySelector('textarea')?.value.startsWith('# Global rules'))
  await page.getByText('Applies across projects. Uses only existing global rules; an empty file gets a TODO template. No workspace facts are used.', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Draft global rules', exact: true }).click()
  await page.locator('#agents-desk-gen').getByText('Draft global rules', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  await page.getByRole('button', { name: 'Apply selected', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('textarea')?.value.includes('Keep guidance reusable.'))
  assert.deepEqual(pageErrors, [])
  console.log('PASS browser identifies global drafting and applies the global proposal')
  for (const [width, height] of [[360,800],[390,844],[430,932],[600,960],[820,1180],[1024,768],[1366,768],[1440,900],[1920,1080]]) {
    await page.setViewportSize({ width, height })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `overflow at ${width}px`)
  }
  console.log('PASS responsive layout at all 9 handoff viewports')
  const hostStyle = await page.evaluate(() => {
    const button = document.createElement('button')
    button.className = 'btn'
    button.textContent = 'Host control'
    document.body.append(button)
    const result = getComputedStyle(button).minHeight
    button.remove()
    return result
  })
  assert.equal(hostStyle, '0px', 'plugin button styles must not escape the settings section')
  console.log('PASS plugin styles remain isolated from host controls')
  const insets = await page.evaluate(() => {
    const host = document.querySelector('.gY7AlW_options')
    const hostRect = host.getBoundingClientRect()
    const panel = document.querySelector('[data-agents-desk]').getBoundingClientRect()
    const view = document.querySelector('#agents-desk-view').getBoundingClientRect()
    const workspace = document.querySelector('.workspace-control').getBoundingClientRect()
    return { hostPadding: getComputedStyle(host).paddingLeft, panelLeft: panel.left - hostRect.left, panelRight: hostRect.right - panel.right, panelWidth: panel.width, contentLeft: view.left - panel.left, workspaceLeft: workspace.left - panel.left }
  })
  assert.equal(insets.hostPadding, '24px')
  assert.ok(Math.abs(insets.panelLeft - 24) < 1, 'panel must use the host inset')
  assert.ok(Math.abs(insets.panelRight - 24) < 1, 'panel must fill the host content width')
  assert.ok(insets.panelWidth > 559, 'wide settings content must not be clamped to a standalone card width')
  assert.ok(Math.abs(insets.contentLeft) < 1, 'view must not add another horizontal inset')
  assert.ok(Math.abs(insets.workspaceLeft) < 1, 'workspace must align with the settings content edge')
  console.log('PASS embedded panel reuses host 24px insets without a second gutter')
  const surfaceBackgrounds = await page.evaluate(() => [
    document.querySelector('[data-agents-desk]'),
    document.querySelector('.brandbar'),
    document.querySelector('.intro'),
    document.querySelector('.tabs'),
    document.querySelector('#agents-desk-view'),
  ].map(element => getComputedStyle(element).backgroundColor))
  assert.ok(surfaceBackgrounds.every(color => color === 'rgba(0, 0, 0, 0)'), 'outer settings surface and chrome must stay transparent')
  console.log('PASS outer surface uses the host background without a painted panel')



  if (screenshots) {
    await page.getByRole('button', { name: 'Discard changes', exact: true }).click()
    content = '# 项目约定\n\n## 项目概览\nDSH 指令文件管理插件。\n运行于宿主 Web 设置面板。\n\n## 开发命令\n`node --test test/*.test.mjs`\n\n## 编码约定\n- 沿用宿主主题变量。\n- 保持中英文文案一致。\n- 文件写入必须携带版本令牌。\n\n## 修改边界\n- 仅编辑宿主实际加载的指令文件。\n- 不增加新的指令注入层。\n'
    await page.goto(`${origin}/?lang=zh`)
    await page.getByRole('textbox').waitFor()
    for (const [width, height] of [[360,800],[390,844],[430,932],[600,960],[820,1180],[1024,768],[1366,768],[1440,900],[1920,1080]]) {
      await page.setViewportSize({ width, height })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
      await page.screenshot({ path: join(screenshots, `editor-${width}.png`), fullPage: true })
      if ([390,1440].includes(width)) {
        await page.getByRole('tab', { name: /生效链/ }).click()
        await page.screenshot({ path: join(screenshots, `chain-${width}.png`), fullPage: true })
        await page.getByRole('tab', { name: /保存历史/ }).click()
        await page.getByRole('button', { name: '查看差异', exact: true }).waitFor()
        await page.screenshot({ path: join(screenshots, `history-${width}.png`), fullPage: true })
        await page.getByRole('tab', { name: '编辑器', exact: true }).click()
      }
    }
    await page.evaluate(() => {
      const style = document.documentElement.style
      style.setProperty('--dsw-alias-bg-base', '#141414')
      style.setProperty('--dsw-alias-bg-layer-2', '#202124')
      style.setProperty('--dsw-alias-label-primary', '#eeeeee')
      style.setProperty('--dsw-alias-label-secondary', '#b9bec7')
      style.setProperty('--dsw-alias-border-l3', '#484e58')
      style.colorScheme = 'dark'
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({ path: join(screenshots, 'editor-dark-390.png'), fullPage: true })
  }

  await page.goto(origin)
  const editor = page.getByRole('textbox')
  const saveButton = page.getByRole('button', { name: 'Save', exact: true })
  const fileWrites = '**/api/agents-desk/file'
  await editor.fill('draft to preserve\n')
  for (const response of [
    { status: 200, contentType: 'text/html', body: '<html>Temporary proxy response</html>' },
    { status: 200, json: {} },
  ]) {
    await page.route(fileWrites, route => route.fulfill(response), { times: 1 })
    await saveButton.click()
    await page.getByRole('alert').getByText('Save failed: Invalid response from the host', { exact: true }).waitFor()
    assert.equal(await editor.inputValue(), 'draft to preserve\n')
    assert.equal(await saveButton.isEnabled(), true)
    assert.equal(await page.getByText('Saved', { exact: true }).count(), 0)
  }
  await saveButton.click()
  await page.getByText('Saved', { exact: true }).waitFor()
  assert.equal(content, 'draft to preserve\n')
  console.log('PASS invalid save acknowledgements preserve the draft and allow retrying')

  await editor.fill('success without a version\n')
  await page.route(fileWrites, route => {
    assert.equal(route.request().postDataJSON().version, version)
    content = 'external change after the save\n'
    version = 'external-version'
    return route.fulfill({ json: { ok: true, bytes: Buffer.byteLength('success without a version\n') } })
  }, { times: 1 })
  await saveButton.click()
  await page.getByText('Reload the file to obtain its current version before writing again.', { exact: true }).waitFor()
  assert.equal(await editor.inputValue(), 'success without a version\n')
  await editor.fill('another draft\n')
  assert.equal(await saveButton.isEnabled(), false)
  const priorSaveCalls = saveCalls
  await page.keyboard.press('Control+s')
  await page.getByRole('button', { name: 'Reload', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard and continue', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('textarea')?.value === 'external change after the save\n')
  assert.equal(priorSaveCalls, saveCalls)
  assert.deepEqual(pageErrors, [])
  console.log('PASS a save acknowledgement without a version cannot authorize an overwrite of newer content')

  await editor.fill('saved without a returned version\n')
  await page.route(fileWrites, route => {
    assert.equal(route.request().postDataJSON().version, version)
    content = route.request().postDataJSON().content
    version = 'recovered-version'
    return route.fulfill({ json: { ok: true, version: null, bytes: Buffer.byteLength(content) } })
  }, { times: 1 })
  await saveButton.click()
  await page.getByText('Saved', { exact: true }).waitFor()
  await editor.fill('saved with the recovered version\n')
  await saveButton.click()
  await page.getByText('Saved', { exact: true }).waitFor()
  assert.equal(content, 'saved with the recovered version\n')
  console.log('PASS the editor recovers a missing version when the saved content still matches')

  await page.route(fileReads, route => route.fulfill({ json: {} }), { times: 1 })
  await page.getByRole('button', { name: 'Reload', exact: true }).click()
  await page.getByRole('alert').getByText('Invalid response from the host', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('textarea')?.value === 'saved with the recovered version\n')
  console.log('PASS malformed file reads report an error and can be retried')

  const editorTab = page.getByRole('tab', { name: 'Editor', exact: true })
  const historyTab = page.getByRole('tab', { name: /history/i })
  const viewDiff = page.getByRole('button', { name: 'View diff', exact: true })
  const isDiffRequest = request => new URL(request.url()).pathname === '/api/agents-desk/history/diff'
  await historyTab.click()
  holdDiff = true
  const openedDiff = page.waitForRequest(isDiffRequest)
  const cancelledOnTabChange = page.waitForEvent('requestfailed', isDiffRequest)
  await viewDiff.click()
  await openedDiff
  await editorTab.click()
  await cancelledOnTabChange
  holdDiff = false
  await historyTab.click()
  await viewDiff.waitFor()
  console.log('PASS leaving history cancels the pending diff and returns to the list')

  const invalidHostResponse = page.getByRole('alert').getByText('Invalid response from the host', { exact: true })
  for (const json of [{}, { hunks: [{}] }]) {
    await page.route('**/api/agents-desk/history/diff?*', route => route.fulfill({ json }), { times: 1 })
    await viewDiff.click()
    await invalidHostResponse.waitFor()
    if (!json.hunks) await page.getByRole('tabpanel').getByRole('button', { name: 'Close', exact: true }).click()
  }
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await page.getByText('No difference from the current content', { exact: true }).waitFor()
  console.log('PASS malformed diff responses stay recoverable in history')

  await editorTab.click()
  await editor.fill('save while a diff is pending\n')
  await historyTab.click()
  holdDiff = true
  const diffBeforeSave = page.waitForRequest(isDiffRequest)
  const cancelledOnSave = page.waitForEvent('requestfailed', isDiffRequest)
  await viewDiff.click()
  await diffBeforeSave
  await page.getByRole('tabpanel').focus()
  await page.keyboard.press('Control+s')
  await page.getByText('Saved', { exact: true }).waitFor()
  await cancelledOnSave
  holdDiff = false
  await viewDiff.waitFor()
  assert.equal(content, 'save while a diff is pending\n')
  console.log('PASS saving invalidates the diff against the previous on-disk version')

  await editorTab.click()
  await page.getByRole('button', { name: 'Select a file', exact: true }).click()
  await page.getByRole('button', { name: /sub\/AGENTS.md/ }).click()
  await page.getByRole('textbox', { name: 'sub/AGENTS.md', exact: true }).fill('nested draft\n')
  await page.getByRole('tab', { name: /Effective chain/ }).click()
  await page.getByRole('tabpanel').getByRole('button', { name: 'Edit', exact: true }).click()
  assert.equal(await page.getByRole('textbox', { name: 'sub/AGENTS.md', exact: true }).inputValue(), 'nested draft\n')
  console.log('PASS editing the selected chain entry reopens its existing draft')

  const outsideShortcutHandled = await page.evaluate(() => {
    const hostButton = document.createElement('button')
    document.body.append(hostButton)
    hostButton.focus()
    const event = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true })
    hostButton.dispatchEvent(event)
    hostButton.remove()
    return event.defaultPrevented
  })
  assert.equal(outsideShortcutHandled, false, 'the editor must leave shortcuts on host controls alone')
  console.log('PASS the save shortcut is scoped to the desk')

  await page.evaluate(() => {
    const fetch = window.fetch
    window.restoreFetch = () => { window.fetch = fetch }
    window.followUpReads = []
    window.fetch = (url, options) => {
      if (options?.method === 'POST') {
        return new Promise(resolve => {
          window.finishWrite = () => resolve(Response.json({ ok: true, version: 'late-write' }))
        })
      }
      window.followUpReads.push(new URL(url).pathname)
      return fetch(url, options)
    }
  })
  assert.equal(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))), false)
  await saveButton.click()
  const afterUnmount = await page.evaluate(async () => {
    window.deskRoot.unmount()
    const unloadAllowed = window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    window.finishWrite()
    await new Promise(resolve => setTimeout(resolve, 0))
    return { unloadAllowed, followUpReads: window.followUpReads }
  })
  assert.deepEqual(afterUnmount, { unloadAllowed: true, followUpReads: [] })
  assert.deepEqual(pageErrors, [])
  console.log('PASS unmount removes the unload guard and retires write callbacks')

  await page.evaluate(() => {
    window.restoreFetch()
    window.mountDesk()
  })
  const nestedEditor = page.getByRole('textbox', { name: 'sub/AGENTS.md', exact: true })
  await nestedEditor.waitFor()
  assert.equal(await nestedEditor.inputValue(), 'nested draft\n')
  assert.equal(await saveButton.isEnabled(), true)
  await page.getByRole('button', { name: 'Discard changes', exact: true }).click()
  await page.evaluate(() => {
    window.deskRoot.unmount()
    window.mountDesk()
  })
  await page.getByRole('textbox', { name: 'AGENTS.md', exact: true }).waitFor()
  assert.equal(await editor.inputValue(), content)
  assert.equal(await saveButton.isEnabled(), false)
  assert.deepEqual(pageErrors, [])
  console.log('PASS reopening the host settings section restores an unsaved draft until it is discarded')

  const otherRoot = '/fixture/other-project'
  const otherPath = `${otherRoot}/AGENTS.md`
  const fixtureWorkspace = { id: 'w', path: root, title: 'Fixture' }
  const otherWorkspace = { id: 'other', path: otherRoot, title: 'Other workspace' }
  let registeredWorkspaces = [fixtureWorkspace]
  let modelReady = false
  const scopeReads = []
  await page.route('**/api/agents-desk/workspaces', route => route.fulfill({ json: {
    workspaces: registeredWorkspaces, defaultCwd: registeredWorkspaces[0]?.path ?? '', homes: { home: otherRoot },
  } }))
  await page.route('**/api/agents-desk/health', route => route.fulfill({ json: {
    capabilities: { fs: true, llm: modelReady, agentDefaultModel: true },
  } }))
  await page.route('**/api/agents-desk/scopes?*', route => {
    const cwd = new URL(route.request().url()).searchParams.get('cwd')
    scopeReads.push(cwd)
    return route.fulfill({ json: { scopes: [scope(`${cwd}/AGENTS.md`, 'AGENTS.md')] } })
  })
  await page.route(fileReads, route => new URL(route.request().url()).searchParams.get('path') === otherPath
    ? route.fulfill({ json: { path: otherPath, exists: true, content: 'other rules\n', version: 'other-v1' } })
    : route.continue())
  await page.goto(origin)
  await editor.waitFor()
  const refreshWorkspace = page.getByRole('button', { name: 'Refresh', exact: true })
  await page.getByText(/No usable model service detected/).waitFor()
  modelReady = true
  const scopesAfterRefresh = page.waitForResponse(response => new URL(response.url()).pathname === '/api/agents-desk/scopes')
  await refreshWorkspace.click()
  await scopesAfterRefresh
  await page.getByText(/No usable model service detected/).waitFor({ state: 'hidden' })
  assert.equal(await page.getByRole('button', { name: 'Draft with model', exact: true }).isEnabled(), true)
  console.log('PASS refreshing the panel picks up newly available model services')

  scopeReads.length = 0
  registeredWorkspaces = [otherWorkspace]
  await refreshWorkspace.click()
  await page.waitForFunction(() => document.querySelector('textarea')?.value === 'other rules\n')
  assert.deepEqual(scopeReads, [otherRoot])
  console.log('PASS workspace refresh follows the registry when the editor is clean')

  await editor.fill('keep my draft after workspace removal\n')
  registeredWorkspaces = [fixtureWorkspace]
  await refreshWorkspace.click()
  await page.getByText('The current workspace is no longer registered with the host.', { exact: true }).waitFor()
  assert.equal(await editor.inputValue(), 'keep my draft after workspace removal\n')
  await page.getByRole('button', { name: 'Workspace', exact: true }).click()
  await page.getByRole('button', { name: /Fixture \/fixture\/project/ }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard and continue', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('textarea')?.value === 'save while a diff is pending\n')
  assert.deepEqual(pageErrors, [])
  console.log('PASS workspace refresh preserves a dirty editor until the workspace switch is confirmed')

  await editor.fill('keep my draft when all workspaces are removed\n')
  registeredWorkspaces = []
  await refreshWorkspace.click()
  await page.getByRole('button', { name: 'Switch workspace', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }).click()
  assert.equal(await editor.inputValue(), 'keep my draft when all workspaces are removed\n')
  await page.getByRole('button', { name: 'Switch workspace', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard and continue', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('textarea')?.value === 'other rules\n')
  console.log('PASS the home fallback stays reachable after removing the last workspace')

  registeredWorkspaces = [otherWorkspace, fixtureWorkspace]
  await refreshWorkspace.click()
  await page.getByRole('button', { name: 'Workspace', exact: true }).click()
  const fixtureOption = page.getByRole('button', { name: /Fixture \/fixture\/project/ })
  await fixtureOption.waitFor()
  await editor.fill('draft during registry refresh\n')
  const registryRefresh = Promise.withResolvers()
  await page.route('**/api/agents-desk/workspaces', async route => route.fulfill({ json: await registryRefresh.promise }), { times: 1 })
  await refreshWorkspace.click()
  await fixtureOption.click()
  const confirmation = page.getByRole('alertdialog')
  await confirmation.waitFor()
  const confirmSwitch = confirmation.getByRole('button', { name: 'Discard and continue', exact: true })
  assert.equal(await confirmSwitch.isEnabled(), false, 'wait for the registry before discarding the draft')
  const updatedRegistry = page.waitForResponse(response => new URL(response.url()).pathname === '/api/agents-desk/scopes')
  registeredWorkspaces = [otherWorkspace]
  registryRefresh.resolve({ workspaces: registeredWorkspaces, defaultCwd: otherRoot })
  await updatedRegistry
  await confirmSwitch.click()
  await page.getByText('That workspace is no longer available.', { exact: true }).waitFor()
  assert.equal(await editor.inputValue(), 'draft during registry refresh\n')
  console.log('PASS confirming a workspace removed during refresh preserves the draft')

  await page.getByRole('button', { name: 'Discard changes', exact: true }).click()
  for (const json of [{}, { draft: 'model proposal', hunks: [{}] }]) {
    await page.route('**/api/agents-desk/generate', route => route.fulfill({ json }), { times: 1 })
    await page.getByRole('button', { name: 'Draft with model', exact: true }).click()
    await page.getByRole('alert').getByText('Generation failed: Invalid response from the host', { exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: /Apply (?:whole draft|selected)/, exact: true }).count(), 0)
    assert.equal(await editor.inputValue(), 'other rules\n')
  }
  console.log('PASS malformed model responses leave the editor intact')

  const largeDiff = diffHunks(Array.from({ length: 6000 }, (_, index) => `old rule ${index}\n`).join(''), 'current rule\n')
  await page.route('**/api/agents-desk/history/diff?*', route => route.fulfill({ json: { hunks: largeDiff } }), { times: 1 })
  await historyTab.click()
  await viewDiff.click()
  const diffRows = page.locator('.diff-line')
  await diffRows.first().waitFor()
  assert.equal(await diffRows.count(), 500)
  assert.match(await diffRows.first().innerText(), /old rule 0$/)
  await page.getByRole('button', { name: 'Next diff lines', exact: true }).click()
  assert.equal(await diffRows.count(), 500)
  assert.match(await diffRows.first().innerText(), /old rule 500$/)
  await page.getByRole('button', { name: 'Previous diff lines', exact: true }).click()
  assert.match(await diffRows.first().innerText(), /old rule 0$/)
  console.log('PASS large diffs stay navigable with a bounded number of rendered rows')

  registeredWorkspaces = [fixtureWorkspace]
  content = 'first line\r\nsecond line\r\n'
  version = 'crlf-v1'
  await page.goto(origin)
  await editor.fill('first line\nsecond line\n')
  await editor.press('Control+Home')
  await editor.press('ArrowRight')
  await editor.press('x')
  await editor.press('y')
  assert.equal(await editor.inputValue(), 'fxyirst line\nsecond line\n')
  await editor.fill('first line edited\nsecond line\n')
  await editor.fill('first line\nsecond line\n')
  assert.equal(await saveButton.isEnabled(), false, 'restoring the original text should clear the dirty state')
  await editor.fill('first line edited\nsecond line\n')
  await saveButton.click()
  await page.getByText('Saved', { exact: true }).waitFor()
  assert.equal(content, 'first line edited\r\nsecond line\r\n')
  assert.deepEqual(pageErrors, [])
  console.log('PASS editing a CRLF file preserves newlines and correctly clears reverted changes')

  content = 'first line\r\nsecond line\nthird line\r\nfourth line\r'
  version = 'mixed-endings-v1'
  await page.goto(origin)
  await editor.fill('first line\ninserted\nsecond line edited\nthird line\nfourth line\n')
  await saveButton.click()
  await page.getByText('Saved', { exact: true }).waitFor()
  assert.equal(content, 'first line\r\ninserted\r\nsecond line edited\nthird line\r\nfourth line\r')

  content = 'first line\rsecond line\nthird line\n'
  version = 'adjacent-endings-v1'
  await page.goto(origin)
  const adjacentEndings = 'first line\n\nthird line\n'
  await editor.fill(adjacentEndings)
  assert.equal(await editor.inputValue(), adjacentEndings)
  await saveButton.click()
  await page.getByText('Saved', { exact: true }).waitFor()
  assert.equal(content, 'first line\r\r\nthird line\n')
  assert.deepEqual(pageErrors, [])
  console.log('PASS editing mixed line endings preserves existing separators')

  const delayedScopes = Promise.withResolvers()
  await page.route('**/api/agents-desk/scopes?*', async route => {
    await delayedScopes.promise
    return route.fulfill({ json: { scopes: [scope(path, 'AGENTS.md')] } })
  }, { times: 1 })
  const discovery = page.waitForRequest(r => new URL(r.url()).pathname === '/api/agents-desk/scopes')
  await page.goto(origin)
  await discovery
  const chainTab = page.getByRole('tab', { name: /Effective chain/ })
  await chainTab.click()
  const defaultFileRead = page.waitForResponse(r => new URL(r.url()).pathname === '/api/agents-desk/file')
  delayedScopes.resolve()
  await defaultFileRead
  await page.getByRole('button', { name: 'Select a file', exact: true }).getByText('AGENTS.md', { exact: true }).waitFor()
  assert.equal(await chainTab.getAttribute('aria-selected'), 'true')
  assert.deepEqual(pageErrors, [])
  console.log('PASS initial file discovery keeps the tab selected while loading')

  const retry = page.getByRole('button', { name: 'Retry', exact: true })
  await page.route('**/api/agents-desk/chain?*', route => route.fulfill({ json: { rows: [null], dynamic: [] } }), { times: 1 })
  await page.getByRole('button', { name: 'Refresh effective chain', exact: true }).click()
  await invalidHostResponse.waitFor()
  await retry.click()
  await page.getByRole('progressbar', { name: 'Rendered budget usage' }).waitFor()
  await invalidHostResponse.waitFor({ state: 'hidden' })
  assert.deepEqual(pageErrors, [])
  console.log('PASS malformed chain rows report a recoverable error')

  await page.route('**/api/agents-desk/scopes?*', route => route.fulfill({ json: { scopes: [null] } }), { times: 1 })
  await refreshWorkspace.click()
  await invalidHostResponse.waitFor()
  await retry.click()
  await invalidHostResponse.waitFor({ state: 'hidden' })
  await editorTab.click()
  assert.equal(await editor.inputValue(), content.replace(/\r\n?/g, '\n'))
  assert.deepEqual(pageErrors, [])
  console.log('PASS malformed scope rows preserve the current editor and can be retried')

  await page.route('**/api/agents-desk/history?*', route => route.fulfill({ json: { backups: [null] } }), { times: 1 })
  await historyTab.click()
  await invalidHostResponse.waitFor()
  await retry.click()
  await viewDiff.waitFor()
  assert.deepEqual(pageErrors, [])
  console.log('PASS malformed history rows report a recoverable error')

} catch (error) {
  console.log('ORIGINAL ERROR:', error.message)
  console.log('DOM:', await page.locator('body').innerText().then(value => value.slice(0, 2000)).catch(() => '(page unavailable)'))
  console.log('PAGE ERRORS:', pageErrors)
  throw error
} finally {
  await browser.close()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
