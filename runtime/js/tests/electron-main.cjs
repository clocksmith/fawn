// Copied alongside the install fixture in a consumer's Electron application.
const { app } = require('electron');
const assert = require('node:assert/strict');

app.whenReady().then(async () => {
  assert.equal(process.type, 'browser');
  assert.ok(process.versions.electron);
  await import('./installed-compute.mjs');
  app.quit();
}).catch(error => {
  console.error(error);
  app.exit(1);
});
