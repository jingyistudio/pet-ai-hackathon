import { mkdir, writeFile } from 'node:fs/promises';

const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:8787');
if (!['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) throw Error('请选择本机服务');
const dest = new URL('../../agent-evidence/', import.meta.url);
await mkdir(dest, { recursive: true });
async function record(path, name, options) {
  const response = await fetch(new URL(path, origin), options);
  const result = await response.json();
  if (!response.ok) throw Error(path + '：' + (result.error || response.status));
  await writeFile(new URL(name, dest), JSON.stringify(result, null, 2) + '\n');
  console.log(response.status, path, name);
}
await record('/api/walk-conditions', 'weather-observation.json');
await record('/api/public-data', 'public-datasets.json');
await record('/api/route-explanation', 'route-explanation.json', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
