const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const REPO = 'ttins-gif/savedata';
const BRANCH = 'main';
const ROOT = __dirname;
const IGNORE_DIRS = new Set(['node_modules', 'bin', '.git']);
const IGNORE_FILES = new Set(['.env', 'Thumbs.db', '.DS_Store']);

function walk(dir, base = '') {
  let files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (IGNORE_DIRS.has(entry.name)) continue;
      files = files.concat(walk(path.join(dir, entry.name), base ? `${base}/${entry.name}` : entry.name));
    } else {
      if (IGNORE_FILES.has(entry.name) || entry.name.endsWith('.log')) continue;
      files.push({
        rel: base ? `${base}/${entry.name}` : entry.name,
        abs: path.join(dir, entry.name),
      });
    }
  }
  return files;
}

function ghApi(endpoint, method = 'GET', bodyObj = null) {
  const args = ['api', endpoint, '-X', method];
  let input;
  if (bodyObj) {
    args.push('--input', '-');
    input = JSON.stringify(bodyObj);
  }
  const out = execFileSync('gh', args, {
    input,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
  });
  return out ? JSON.parse(out) : null;
}

function main() {
  const message = process.argv.slice(2).join(' ') || `Update SaveData (${new Date().toISOString()})`;
  const files = walk(ROOT);
  console.log(`Đang đồng bộ ${files.length} tệp lên https://github.com/${REPO} ...`);

  let uploaded = 0;
  for (const f of files) {
    const contentBase64 = fs.readFileSync(f.abs).toString('base64');
    let sha = undefined;
    try {
      const existing = ghApi(`/repos/${REPO}/contents/${f.rel}?ref=${BRANCH}`, 'GET');
      if (existing && existing.sha) {
        const remoteClean = (existing.content || '').replace(/\s+/g, '');
        if (remoteClean === contentBase64) {
          continue; // unchanged
        }
        sha = existing.sha;
      }
    } catch {
      // file does not exist yet
    }

    const payload = {
      message,
      content: contentBase64,
      branch: BRANCH,
    };
    if (sha) payload.sha = sha;

    ghApi(`/repos/${REPO}/contents/${f.rel}`, 'PUT', payload);
    console.log(`  ✓ ${f.rel}`);
    uploaded += 1;
  }

  if (uploaded === 0) {
    console.log('Tất cả tệp trên GitHub đã là bản mới nhất.');
  } else {
    console.log(`\n✅ Đã cập nhật ${uploaded} tệp lên https://github.com/${REPO}`);
  }
}

main();
