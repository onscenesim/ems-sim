'use strict';
// The real simulator shell, mixer and disaster controller, with local QA controls.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.EMS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ems-skull-preview-'));
const express = require('express');
const app = express();
app.get('/black-cloud-preview', (_req, res) => {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  res.type('html').send(html.replace('</body>', '<script src="/black-cloud-controls.js"></script></body>'));
});
app.get('/black-cloud-controls.js', (_req, res) => res.sendFile(path.join(__dirname, 'preview-black-cloud-controls.js')));
app.use(require('../src/server/app'));
const port = Number(process.env.PORT || 3147);
app.listen(port, '127.0.0.1', () => console.log(`Black Cloud preview → http://localhost:${port}/black-cloud-preview`));
