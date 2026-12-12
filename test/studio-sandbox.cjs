// Use the actual Studio component with the local identity/API fixture. In deployed
// mode only the editor engine is live: the host and API never reach production.
const assert = require('node:assert/strict');
const deployed = process.argv.includes('--deployed');
const preview = 'http://127.0.0.1:5194', devEngine = 'http://127.0.0.1:8787';
const app = deployed ? 'https://switchbeats.studio' : preview;
const engine = deployed ? 'https://creator.switchbeats.studio' : devEngine;

async function openStudio(page) {
  // No live reload during a recording, even when another local file changes.
  await page.routeWebSocket('**/*', () => {});
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (route.request().method() !== 'GET') return route.abort();
    if (url.origin === engine) return route.continue();
    if (url.origin !== preview && url.origin !== app) return route.abort();
    if (url.pathname.startsWith('/api/') && url.pathname !== '/api/studio-editor') return route.abort();
    if (!deployed) return route.continue();
    const response = await route.fetch({url:preview + url.pathname + url.search, maxRedirects:0});
    if (url.pathname === '/src/lib/studio-editor-engine.ts') {
      const js = await response.text();
      assert.ok(js.includes(devEngine));
      return route.fulfill({response, body:js.replaceAll(devEngine, engine)});
    }
    return route.fulfill({response,headers:{...response.headers(),'access-control-allow-origin':app}});
  });
  await page.goto(app + '/studio/editor/new');
  await page.getByRole('button',{name:'Save',exact:true}).waitFor();
  await page.waitForFunction(() => !document.body.innerText.includes('Starting the editor'));
  const frame = page.frames().find(f => f.url().startsWith(engine + '/'));
  assert.equal(await frame.title(),'SwitchBeats Studio Editor');
  await frame.waitForFunction(() => window.PKSwitchBeatsEmbed && PKAudioEditor.multitrack);
  assert.equal(await page.locator('vite-error-overlay').count(),0);
  return frame;
}
module.exports = {openStudio,engine};
