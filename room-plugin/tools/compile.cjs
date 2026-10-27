'use strict';
// Compile the plugin with Paseo's own compiler, the same one the daemon runs on install
// and reload. Run in Electron's Node mode so the read-only asar is readable:
//   set ELECTRON_RUN_AS_NODE=1 && "C:\Program Files\Paseo\Paseo.exe" tools\compile.cjs [pluginDir]
const path = require('node:path');
const { compilePlugin } = require('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/server/dist/server/server/plugins/compiler.js');
const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
compilePlugin({ client: path.join(root, 'index.client.tsx'), server: path.join(root, 'index.server.ts') }).then(bundles => {
  console.log(JSON.stringify({ compiled: true, root, clientBytes: Buffer.byteLength(bundles.clientBundle), serverBytes: Buffer.byteLength(bundles.serverBundle) }));
}).catch(error => { console.error(`compile failed: ${error.message}`); process.exitCode = 1; });
