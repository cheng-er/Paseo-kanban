import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
/** Kept outside tools/, which deployment intentionally excludes. */
export function ensureLineCommand(home:string,pluginPath:string):string {
  const bin=path.join(home,'discussion-room','bin');
  fs.mkdirSync(bin,{recursive:true});
  const command=path.join(bin,'room-line.cmd');
  const script=path.join(pluginPath,'commands','room-line.mjs');
  const moduleCommand=path.join(bin,'room-line.mjs');
  // Node receives argv directly: cmd.exe would expand literal %VARIABLE% in user text.
  fs.writeFileSync(moduleCommand,`import {main} from ${JSON.stringify(pathToFileURL(script).href)};\nimport path from 'node:path';\nimport {fileURLToPath} from 'node:url';\nconst home=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');\nawait main(['--home',home,...process.argv.slice(2)]);\n`,'utf8');
  fs.writeFileSync(command,`@echo off\r\nsetlocal\r\nfor %%I in ("%~dp0..\\..") do set "ROOM_LINE_HOME=%%~fI"\r\nnode "${script}" --home "%ROOM_LINE_HOME%" %*\r\nexit /b %errorlevel%\r\n`,'utf8');
  return moduleCommand;
}
