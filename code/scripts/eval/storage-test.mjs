// 验证 storage/provider 本地实现：put→get→del 往返 + publicUrl
import fs from 'node:fs';
for (const line of fs.readFileSync('.env.local', 'utf8').split('\n')) {
  const s = line.trim(); if (!s || s.startsWith('#')) continue;
  const i = s.indexOf('='); if (i > 0) process.env[s.slice(0, i).trim()] = s.slice(i + 1).trim();
}
const S = await import('../../lib/storage/provider.js');
console.log('activeProvider:', S.activeProvider());

const key = 'pets/test/hello.txt';
const put = await S.put(key, Buffer.from('moodmold storage ✓'));
console.log('put →', JSON.stringify(put));
const got = await S.get(key);
console.log('get →', got ? got.toString() : null, '(len', got?.length, ')');
console.log('publicUrl →', S.publicUrl(key));
const del = await S.del(key);
console.log('del →', del);
const after = await S.get(key);
console.log('get after del →', after);
console.log(put.url && got && del && !after ? '\n✅ 往返通过' : '\n❌ 异常');
