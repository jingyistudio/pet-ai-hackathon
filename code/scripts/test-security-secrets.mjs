// 密钥 fail-closed 单测——吃仓库真文件，不手抄逻辑。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../lib/') + '/';
let pass=0, fail=0;
const ok=(n,c)=>{ if(c){pass++;console.log('  ✓',n);} else {fail++;console.log('  ✗',n);} };

process.env.NODE_ENV='production';
delete process.env.JWT_SECRET; delete process.env.VERCEL_OIDC_TOKEN; delete process.env.CLAIM_CODE_SECRET;
const S=await import(R+'app-secrets.js'), PM=await import(R+'private-media.js'), CC=await import(R+'claim-code.js');

console.log('生产环境、密钥全没配：');
ok('sessionSecret(soft) 回 null，不给公开兜底串', S.sessionSecret({soft:true})===null);
ok('sessionSecret() 硬取抛 503', (()=>{try{S.sessionSecret();return false}catch(e){return e.status===503}})());
ok('privateMediaUrl 不发链接', PM.privateMediaUrl('pets/abc/x.jpg')==='');
ok('空签名读不到私图（曾经 0===0 会放行）', PM.verifyPrivateMediaToken({p:'pets/abc/x.jpg',e:Date.now()+60000,s:''})==='');
ok('乱签名也读不到', PM.verifyPrivateMediaToken({p:'pets/abc/x.jpg',e:Date.now()+60000,s:'deadbeef'})==='');
ok('claimCodeLookup 抛 503 而不是用公开常量算', (()=>{try{CC.claimCodeLookup('MM-7K9Q-2F');return false}catch(e){return e.status===503}})());

console.log('生产环境、密钥配好：');
process.env.JWT_SECRET='a-real-random-secret-for-test-only';
process.env.CLAIM_CODE_SECRET='another-real-random-secret';
const url=PM.privateMediaUrl('pets/abc/x.jpg');
ok('正常发链接', url.startsWith('http') && url.includes('&s='));
const q=Object.fromEntries(new URL(url).searchParams);
ok('自己签的自己认', PM.verifyPrivateMediaToken(q)==='pets/abc/x.jpg');
ok('改 key 就不认', PM.verifyPrivateMediaToken({...q,p:'pets/other/y.jpg'})==='');
ok('过期的不认', PM.verifyPrivateMediaToken({...q,e:Date.now()-1})==='');
ok('越权前缀不认', PM.verifyPrivateMediaToken({...q,p:'private/secret.jpg'})==='');
ok('claimCodeLookup 稳定', CC.claimCodeLookup('MM-7K9Q-2F')===CC.claimCodeLookup('MM-7K9Q-2F'));
ok('换密钥指纹会变（证明真吃密钥）', (()=>{const b=CC.claimCodeLookup('MM-7K9Q-2F');process.env.CLAIM_CODE_SECRET='rotated';return CC.claimCodeLookup('MM-7K9Q-2F')!==b})());

console.log('本机开发不被挡：');
process.env.NODE_ENV='development'; delete process.env.JWT_SECRET; delete process.env.CLAIM_CODE_SECRET;
ok('给假密钥且名字带 not-for-production', String(S.sessionSecret()).includes('not-for-production'));
ok('claimCodeLookup 能算', typeof CC.claimCodeLookup('MM-7K9Q-2F')==='string');

console.log(`\n${fail===0?'全绿':'有红'}：${pass} 过 / ${fail} 挂`);
process.exit(fail===0?0:1);
