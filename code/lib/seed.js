// 注意：这个文件里写的每一个字都会真的落进数据库 —— 宠物名、标签、宣言、心情，
// 一旦种子跑过，用户就会在名片、广场、附近里看到它们。
// 所以这里的内容必须按「对外文案」的标准来写：
//   · 零 emoji —— 全 App 铁律（UI_ICON_PLAYBOOK）。前端那套 emoji 扫描只扫
//     miniprogram/，从数据库流进来的 emoji 它永远发现不了：2026-08-07 就是这么
//     让 6 只示例宠物顶着一身 emoji 在线上挂了很久。
//   · 温柔、口语、有成品感，别出现「示例 / 占位 / demo / 敬请期待」这类自贬字眼。
//   · 改这里之前先想一遍：这句话被陌生用户看到，配得上 Moodmold 吗。
// 另：种子数据不再无条件跑，闸门见本文件底部 seedDemoData()。

import { sql } from './db.js';
import { hashPassword } from './password.js';
import { upsertEmailIdentity } from './users.js';
import { getDemoPetMedia, getMimiMedia } from './pet-media.js';

// 种子闸门：线上（NODE_ENV=production）默认不跑。
// 为什么（2026-08-07 体检 P0-3）：ensureReady() 被 143 处 handler 调用 = 每次冷启动都跑，
// 于是三个演示账号 + 6 只示例宠物 + 一个永久有效的演示 NFC 令牌被无条件塞进生产库，
// 还虚高了运营看板的宠物数 / 用户数。
// 想在类生产环境临时种一次：显式配 SEED_DEMO=1（临时开、用完关掉）。
function seedGateReason() {
  if (String(process.env.SEED_DEMO || '') === '1') return null; // 显式开闸，任何环境都放行
  if (process.env.NODE_ENV === 'production') {
    return 'NODE_ENV=production 且未显式设置 SEED_DEMO=1';
  }
  return null;
}

// 演示账号的密码只从环境变量读，代码里一个明文都不留。
// 为什么：fork 仓是 PUBLIC，之前的写死密码等于把正式令牌的钥匙贴在门口
//（照抄密码 POST /api/auth/email?action=login 就能拿到真实身份，login 还没有限流）。
// 没配环境变量就不种这几个账号 —— 绝不回落到硬编码兜底，
// 否则哪天有人误开了 SEED_DEMO，又会造出一批「密码已经公开」的账号。
const DEMO_ACCOUNT_SPECS = [
  {
    email: 'demo@example.com',
    passwordEnv: 'SEED_DEMO_PASSWORD_1',
    displayName: '演示用户 A',
    petIds: ['demo-mimi', 'demo-barnaby', 'demo-lulu'],
  },
  {
    email: 'demo2@example.com',
    passwordEnv: 'SEED_DEMO_PASSWORD_2',
    displayName: '演示用户 B',
    petIds: ['demo-nuonuo'],
  },
  {
    email: 'demo3@example.com',
    passwordEnv: 'SEED_DEMO_PASSWORD_3',
    displayName: '演示用户 C',
    petIds: ['demo-bobo'],
  },
];

/** 当前环境里「配了密码、因此才会被种」的演示账号；一个都没配就是空数组。 */
export function getDemoAccounts() {
  const missing = DEMO_ACCOUNT_SPECS
    .filter((spec) => !String(process.env[spec.passwordEnv] || ''))
    .map((spec) => spec.passwordEnv);
  // 只配了一部分也要吭声，别让「少了一个演示账号」变成事后才发现的谜题。
  if (missing.length && missing.length < DEMO_ACCOUNT_SPECS.length) {
    console.warn(`[seed] 这几个演示账号没建，因为对应的环境变量没配：${missing.join(', ')}`);
  }
  return DEMO_ACCOUNT_SPECS
    .map((spec) => ({
      email: spec.email,
      displayName: spec.displayName,
      petIds: spec.petIds,
      passwordEnv: spec.passwordEnv,
      password: String(process.env[spec.passwordEnv] || ''),
    }))
    .filter((account) => account.password.length > 0);
}

// personaEmoji 一律 null、tags 一律纯文字 —— 和 lib/social.js 的种子卡片保持一致（零 emoji 铁律）。
// 界面上人格用图标呈现，persona_emoji 只是留给旧契约的空字段，别再往里塞表情。
const DEMO_PETS = {
  'demo-mimi': {
    name: '咪咪',
    species: 'cat',
    age: '2 岁',
    breed: '家猫',
    personaType: 'ISFP',
    personaName: '温柔观察家',
    personaEmoji: null,
    personaTagline: '安静、细腻、享受陪伴的小太阳',
    personaMatch: 'ENFP 社交小太阳',
    tags: ['慢热', '爱晒太阳', '轻手轻脚', '偶尔傲娇'],
    declaration: '我不爱凑热闹，有阳光和你在的地方，就是我的全世界。',
  },
  'demo-barnaby': {
    name: '巴纳比',
    species: 'dog',
    age: '3 岁',
    breed: '腊肠犬',
    personaType: 'ENFP',
    personaName: '活力使者',
    personaEmoji: null,
    personaTagline: '热情、好奇、黏人、充满创意',
    personaMatch: 'ISFP 温柔观察家',
    tags: ['超黏人', '爱热闹', '爱撒娇', '情感丰富'],
    declaration: '我不只是一只狗，我是你世界里最闪亮的那道光——只要你别忘记抱我。',
  },
  'demo-lulu': {
    name: '露露',
    species: 'cat',
    age: '4 岁',
    breed: '英短',
    personaType: 'INFP',
    personaName: '梦幻游侠',
    personaEmoji: null,
    personaTagline: '安静观察、内心戏很多的小哲学家',
    personaMatch: 'ENFJ 暖心管家',
    tags: ['安静', '爱观察', '偶尔疯跑', '怕生人'],
    declaration: '我不吵不闹，但你的每一次回家，我都在门边等你。',
  },
  'demo-nuonuo': {
    name: '糯糯',
    species: 'cat',
    age: '1 岁',
    breed: '布偶',
    personaType: 'ESFJ',
    personaName: '暖心管家',
    personaEmoji: null,
    personaTagline: '黏人、贴心、把主人当成全世界',
    personaMatch: 'INFP 梦幻游侠',
    tags: ['超黏人', '贪吃', '爱撒娇', '胆小心细'],
    declaration: '你在哪儿，哪儿就是家。没有你的沙发，我就不想躺。',
  },
  'demo-bobo': {
    name: '波波',
    species: 'ferret',
    age: '2 岁',
    breed: '宠物貂',
    personaType: 'ENTP',
    personaName: '捣蛋发明家',
    personaEmoji: null,
    personaTagline: '机灵、调皮、永远有新点子',
    personaMatch: 'ISTJ 秩序守护者',
    tags: ['好奇', '调皮', '精力旺', '藏袜子'],
    declaration: '规则？那是给别的宠物准备的。我的使命是让你又气又笑。',
  },
};

function mediaForDemoPet(petId) {
  const media = getDemoPetMedia(petId);
  return {
    imageUrl: media.imageUrl || null,
    videos: media.videos || {},
    videoFallback: media.videoFallback || {},
  };
}

async function ensurePublicMimi() {
  const { rows } = await sql`SELECT id FROM pets WHERE id = 'mimi' LIMIT 1`;
  const mimiMedia = getMimiMedia();

  if (rows.length) {
    if (mimiMedia.imageUrl) {
      await sql`
        UPDATE pets SET
          image_url = COALESCE(${mimiMedia.imageUrl}, image_url),
          videos = ${JSON.stringify(mimiMedia.videos)}::jsonb,
          video_fallback = ${JSON.stringify(mimiMedia.videoFallback)}::jsonb,
          updated_at = now()
        WHERE id = 'mimi' AND image_url LIKE '/assets/%'
      `;
    }
    return;
  }

  await sql`
    INSERT INTO pets (
      id, name, species, age, persona_type, persona_name, persona_emoji,
      persona_tagline, persona_match, persona_stars, tags, declaration,
      image_url, videos, video_fallback, status, mood, mood_emoji
    ) VALUES (
      'mimi',
      '咪咪',
      'cat',
      '4岁半',
      'ISFP',
      '阳光艺术家',
      NULL,
      '安静、专情、活在当下，有阳光的地方就有幸福。',
      'ENFP 社交小太阳',
      5,
      ${JSON.stringify(['晒太阳必睡', '只认主人', '爱吃虾', '天使乖宝'])},
      '我不爱凑热闹，有阳光的地方就是我的世界。我不会扑上来讨好谁——但你回家的脚步声，我永远第一个听见。',
      ${mimiMedia.imageUrl},
      ${JSON.stringify(mimiMedia.videos)},
      ${JSON.stringify(mimiMedia.videoFallback)},
      'ready',
      '开心',
      NULL
    )
  `;

  await sql`
    INSERT INTO nfc_tokens (token, pet_id, status, token_type)
    VALUES ('mimi-nfc-demo', 'mimi', 'active', 'pet_tag')
    ON CONFLICT (token) DO NOTHING
  `;
}

async function ensureDemoPet(petId, ownerId) {
  const def = DEMO_PETS[petId];
  if (!def) return;

  const media = mediaForDemoPet(petId);
  const { rows } = await sql`SELECT id, owner_id, image_url FROM pets WHERE id = ${petId} LIMIT 1`;
  if (rows.length) {
    if (!rows[0].owner_id) {
      await sql`UPDATE pets SET owner_id = ${ownerId}::uuid, updated_at = now() WHERE id = ${petId}`;
    }
    if (media.imageUrl && String(rows[0].image_url || '').startsWith('/assets/')) {
      await sql`
        UPDATE pets SET
          image_url = ${media.imageUrl},
          videos = ${JSON.stringify(media.videos)}::jsonb,
          video_fallback = ${JSON.stringify(media.videoFallback)}::jsonb,
          updated_at = now()
        WHERE id = ${petId}
      `;
    }
    return;
  }

  await sql`
    INSERT INTO pets (
      id, owner_id, name, species, age, breed, mood, mood_emoji,
      persona_type, persona_name, persona_emoji, persona_tagline, persona_match,
      persona_stars, tags, declaration, image_url, videos, video_fallback, status
    ) VALUES (
      ${petId},
      ${ownerId}::uuid,
      ${def.name},
      ${def.species},
      ${def.age},
      ${def.breed},
      '开心',
      NULL,
      ${def.personaType},
      ${def.personaName},
      ${def.personaEmoji},
      ${def.personaTagline},
      ${def.personaMatch},
      5,
      ${JSON.stringify(def.tags)},
      ${def.declaration},
      ${media.imageUrl},
      ${JSON.stringify(media.videos)},
      ${JSON.stringify(media.videoFallback)},
      'ready'
    )
  `;
}

async function ensureDemoUsers() {
  const accounts = getDemoAccounts();
  if (!accounts.length) {
    // 不能静默跳过：这个项目吃过「静默 skip 几个月没人发现」的亏。
    console.warn(
      '[seed] 未创建演示账号：一个 SEED_DEMO_PASSWORD_1 / _2 / _3 都没配。' +
        ' 演示账号的密码只从环境变量读（代码里不留明文，fork 仓是公开的）。' +
        ' 需要演示账号就配好这几个变量再重启，注意别用弱密码。'
    );
    return { seeded: 0, reason: 'no_demo_password_env' };
  }

  for (const account of accounts) {
    const secretHash = await hashPassword(account.password);
    // verified = true：只有本地 / 显式开闸的环境才会走到这里，跳过邮箱验证仅为省事，
    // 生产库不该再有这几个 identity（线上残留需要在控制台清掉，代码删不了历史数据）。
    const userId = await upsertEmailIdentity(account.email, secretHash, true);
    await sql`
      UPDATE users SET display_name = ${account.displayName}, email = ${account.email}
      WHERE id = ${userId}::uuid
    `;
    for (const petId of account.petIds) {
      await ensureDemoPet(petId, userId);
    }
  }
  return { seeded: accounts.length, reason: null };
}

export async function seedDemoData() {
  const blockedReason = seedGateReason();
  if (blockedReason) {
    console.warn(
      `[seed] 未写入任何示例数据：${blockedReason}。` +
        ' 示例宠物 / 演示账号 / 演示 NFC 令牌都不会进库（这是生产环境应有的行为）。' +
        ' 确实需要在这个环境种一次，就临时设 SEED_DEMO=1 并配好 SEED_DEMO_PASSWORD_1/2/3，用完记得关掉。'
    );
    return { seeded: false, reason: blockedReason };
  }

  await ensurePublicMimi();
  const users = await ensureDemoUsers();
  return { seeded: true, reason: null, demoUsers: users.seeded };
}
