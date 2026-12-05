// lib/pet-contact.js —— 「外人能不能联系上主人」这一个判断的唯一实现（2026-09-02）。
//
// 为什么单独抽一个文件：这是一条**隐私门控**——判错的两个方向都很贵（该露不露＝捡到宠物的人
// 走进死路；不该露却露＝主人手机号跟着每一次转发跑出去）。抽成纯函数后 scripts/test-security-pet-contact.mjs
// 能直接吃这份真文件跑用例，而不是在测试里手抄一遍同样的 if（手抄的测试只会证明手抄得对）。
//
//   ① 常态 tagContact —— 只有【手里真拿着实体牌扫码】的人能一键拨通，页面只显示脱敏号。
//      起因：狗跑丢的那一刻主人多半还不知道，「必须先手动开走失模式」等于把最该有用的时刻
//      做成死路（扫码只看到一行「主人暂未公开联系方式」）。
//   ② 加强广播 lost —— 主人手动开了走失：对【任何拿到链接的人】公开电话/微信/留言，
//      因为这时候要的就是扩散。到 until 自动失效。
//
// 🔴 viaTag 的判据只能是「nfcToken 查库验过」。绝不能用 from=nfc 这类 URL 参数——
//    那种参数谁都能在链接后面加一个，等于把号码对全网公开。调用方负责保证这一点。

// 走失窗口是否已过（until 为空 = 一直开着，主人自己关）。
//   解析不出来的时间一律当作【没设过期】：走失是救命功能，把还在找的宠物的联系方式提前撤掉，
//   比多公开一会儿更伤人；而这个状态在主人那边是显式可见、随时能关的。
export function lostWindowExpired(until, now) {
  const raw = String(until == null ? '' : until).trim();
  if (!raw) return false;
  const t = Date.parse(raw);
  if (!Number.isFinite(t)) return false;
  return t <= (Number.isFinite(now) ? now : Date.now());
}

// 138****8888：页面上只显示这个，真号码只喂给拨号动作。
//   位数不够(<7)就返回空串——与其显示一个能被反推的半截号码，不如不显示。
export function maskPhone(p) {
  const d = String(p == null ? '' : p).replace(/\D/g, '');
  if (d.length < 7) return '';
  return d.slice(0, 3) + '****' + d.slice(-4);
}

// 走失模式此刻是否真的在广播（开着 且 没过期）。
export function isLostActive(lost, now) {
  return !!(lost && lost.on && !lostWindowExpired(lost.until, now));
}

// 唯一出口：给定「主人存的 lost 设置 + 这次请求是不是真扫了牌 + 主人信息里的号码」，
// 算出这次响应该带什么。返回 { lost, tagContact }，任一为 null 表示该字段不出现在响应里。
export function resolveContactExposure({ lost, viaTag, ownerPhone, hasChip, now } = {}) {
  const l = (lost && typeof lost === 'object' && !Array.isArray(lost)) ? lost : null;
  const chip = !!hasChip;
  const active = isLostActive(l, now);

  if (active) {
    const lostPhone = String(l.phone || '').trim();
    // 走失态一般信息更全，不必再叠一份常态拨号——但 lost.phone 可以是空的（走丢半屏只要求电话 / 微信至少填一个）。
    //   2026-09-19 visitor-5：主人开了走丢、把电话删掉只留微信时，以前这里写死 tagContact:null，
    //   结果【手里拿着牌】的人反而没了平时就有的「打给主人」，偏偏走丢时最需要能直接打。
    //   现在只在这一种情况下补回常态那一档，条件和下面常态分支一字不差：
    //     真扫了牌（viaTag）+ 主人没关扫牌拨号（tagCall !== false）+ 主人信息里真有号。
    //   🔴 只取 ownerPhone（lost.phone 此时本来就是空的），不扩大公开范围：lost 广播里照样没有电话，
    //      转发链接进来的人仍然看不到号码；关了扫牌拨号的主人一律不给。
    let tagContact = null;
    if (!lostPhone && viaTag && l.tagCall !== false) {
      const phone = String(ownerPhone || '').trim();
      const masked = maskPhone(phone);
      if (phone && masked) tagContact = { phone, masked, hasChip: chip };
    }
    return {
      lost: {
        on: true,
        phone: lostPhone,
        wechat: String(l.wechat || '').trim(),
        note: String(l.note || '').trim(),
        // 芯片提示只给【布尔】不给号码(号码仍私域)：捡到的人知道「送任意宠物医院可扫码核实身份」即可
        hasChip: chip,
      },
      tagContact,
    };
  }

  // 常态：三个条件缺一不可 —— 真扫了牌、主人没关掉这项、确实留了号码。
  //   tagCall 老数据没有这个键 → !== false 判成 true，正是想要的默认常态（见 lib/pet-profile.js cleanLost）。
  if (!viaTag) return { lost: null, tagContact: null };
  if (l && l.tagCall === false) return { lost: null, tagContact: null };
  const phone = String(ownerPhone || (l && l.phone) || '').trim();
  if (!phone) return { lost: null, tagContact: null };
  const masked = maskPhone(phone);
  if (!masked) return { lost: null, tagContact: null }; // 号码不像号码就别给拨号入口
  return { lost: null, tagContact: { phone, masked, hasChip: chip } };
}

export default { resolveContactExposure, isLostActive, lostWindowExpired, maskPhone };
