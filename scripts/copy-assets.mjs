import fs from 'node:fs';
import path from 'node:path';

const migrationsSrc = path.resolve('src/storage/migrations');
const migrationsDest = path.resolve('dist/src/storage/migrations');
fs.mkdirSync(migrationsDest, { recursive: true });
for (const name of fs.readdirSync(migrationsSrc)) {
  if (name.endsWith('.sql')) {
    fs.copyFileSync(path.join(migrationsSrc, name), path.join(migrationsDest, name));
  }
}

const uiSrc = path.resolve('src/ui');
const uiDest = path.resolve('dist/ui');
fs.mkdirSync(uiDest, { recursive: true });
for (const name of fs.readdirSync(uiSrc)) {
  fs.copyFileSync(path.join(uiSrc, name), path.join(uiDest, name));
}
console.log('copied migrations and UI assets to dist');
