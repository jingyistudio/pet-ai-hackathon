// utils/subscribe.js — 微信「一次性订阅消息」授权：把推送额度一张一张攒起来。
//
// 【先理解这件事，再改这个文件】
//   宠物类目**只能用一次性订阅**（长期订阅只开放给政务民生/医疗/交通/金融/教育，微信官方文档写死）。
//   一次性订阅的模型是「一次授权换一条」：用户每同意一次，服务端才能推一条；推完就没了。
//   所以这不是一个开关，是**一张一张的票**。到期那天手上没票 = 一条也发不出去。
//   2026-08-09～08-13 线上跑了 6 次定时任务、实际推送 0 条，一半原因就是没人填生日，
//   另一半就是**没票**：全 App 当时只有两个很深的地方会问用户要票。
//
//   于是把「要票」这个动作从"偶尔路过的深处入口"改成"挂在用户本来就会做的手势上"，
//   并在这里做一层自适应节流，保证「攒得多」和「不烦人」同时成立：
//
//   🔑 关键机制：微信授权弹窗上有一行默认勾选的「总是保持以上选择，不再询问」。
//      用户勾了之后，**后续调用不再弹窗，但每次照样 +1 条额度**。
//      也就是说，对勾过的人，我们可以在每个合格手势上静默续票，他完全无感。
//
//   ❓ 怎么知道用户勾没勾？微信不告诉我们。但可以**测耗时**：
//      静默续票是纯本地返回（几十毫秒）；真弹了窗必须等用户动手（至少几百毫秒起）。
//      所以 elapsed < SILENT_MS 且拿到 accept ⇒ 判定为"静默模式"，往后不再节流。
//      判错的代价也很小：最坏情况是多节流一天，绝不会变成"疯狂弹窗"。
//
// ⚠️ 微信硬规定：requestSubscribeMessage **必须由用户点击行为直接触发**，
//    放在 showModal 回调、setTimeout、await 之后都弹不出来（查过官方社区，不是玄学）。
//    所以调用点必须在 tap 处理函数的同步流程里——加新调用点前先确认这一条。
//
// ⚠️ TMPL_GROWTH 必须与后端 lib/reminder-push 的 REMINDER_TMPL_GROWTH 一致（回访提醒模板）。
const TMPL_GROWTH = 'Qp94Scxjs7ypw6k5TvMf-ePWo8EHGoHYcT-ymVBD-nI';
// 「有人扫了身份牌」提醒的模板（① 扫牌→微信通知主人）。和后端 TAG_SCAN_TMPL 必须是同一个 id。
//   id 填在下面。必须与后端 lib/reminder-push 的 TAG_SCAN_TMPL 一致（现在两边都是这个值）。
//   空字符串 = 还没配 → 下面 .filter(Boolean) 会把它丢掉，只攒回访提醒；绝不填错 id（无效 id 会让整次
//   requestSubscribeMessage 失败、连回访提醒的票也攒不到）。
const TMPL_SCAN = '33iGB-mAiL7dB2WIwumHv2vBcYelRe2js0MpeWQHHm8';

//   以前和到期提醒共用 TMPL_GROWTH，家人打一次卡就吃掉主人攒的一张票，疫苗驱虫到期那条就推不出去了。
//   票单独攒、节流也单独算（见 maybeAskFamilySub），不和到期提醒互相挤。
const TMPL_FAMILY = 'G91tMUZO5m_D9x_nJoQUPrhefU-YME9sCOxEeSTTuN0';

const KEY = 'mm_sub_state';
const KEY_FAMILY = 'mm_sub_state_family';
const SILENT_MS = 400;              // 低于这个耗时＝没弹窗（用户勾过「不再询问」）
const COOLDOWN_ACCEPTED = 20 * 3600 * 1000;  // 同意过、但还会弹窗的人：一天最多问一次
const COOLDOWN_REJECTED = 7 * 24 * 3600 * 1000; // 明确拒过：退避一周，别追着问

function _read(key) {
  try { return wx.getStorageSync(key || KEY) || {}; } catch (e) { return {}; }
}
function _write(s, key) {
  try { wx.setStorageSync(key || KEY, s); } catch (e) {}
}

// 现在该不该问。返回 true=可以问。
function _shouldAsk(st) {
  // 'ban'＝用户在小程序设置里把这个模板关掉了。再问也弹不出来，纯浪费，且他已经明确表过态。
  if (st.result === 'ban') return false;
  // 判定过是静默模式 → 每个合格手势都续，反正他看不见
  if (st.silent) return true;
  if (!st.lastAskAt) return true; // 从没问过 → 第一次总要问
  const since = Date.now() - (Number(st.lastAskAt) || 0);
  return since >= (st.result === 'reject' ? COOLDOWN_REJECTED : COOLDOWN_ACCEPTED);
}

// 底层：真的调一次微信。返回 Promise<{ ok, state, elapsed }>，任何异常都吞掉不打扰用户。
//   tmplIds / main 不传＝到期提醒那一组（回访提醒 + 扫牌）；main＝拿哪一个模板的结果判断同意没同意。
function _request(tmplIds, main) {
  const ids = tmplIds || [TMPL_GROWTH, TMPL_SCAN].filter(Boolean);
  const key = main || TMPL_GROWTH;
  const t0 = Date.now();
  return new Promise((resolve) => {
    if (!wx.requestSubscribeMessage) { resolve({ ok: false, state: '', elapsed: 0 }); return; }
    wx.requestSubscribeMessage({
      // 一次手势顺带把两种票都攒上（回访提醒 + 扫牌提醒）；微信一次最多 3 个一次性模板。
      //   TMPL_SCAN 没配时被 filter 掉，等于只请求回访提醒，和以前完全一样。
      tmplIds: ids,
      success(res) {
        const s = (res && res[key]) || '';
        resolve({ ok: s === 'accept', state: s, elapsed: Date.now() - t0, res: res || {} });
      },
      // fail 常见于「未在页面点击事件中调用」和模板 id 没配——都不该打扰用户
      fail() { resolve({ ok: false, state: '', elapsed: Date.now() - t0 }); },
    });
  });
}

/**
 * 在一个用户手势里顺手攒一张票。**必须在 tap 处理函数的同步流程里调**（见文件抬头）。
 * 全程静默：同意、拒绝、弹不出来，用户都不会看到我们自己的任何提示。
 * @param {string} trigger 埋点用的来源标记（'due_done' / 'record_save' / 'picker_save' …）
 * @returns {Promise<boolean>} 这次有没有拿到一张票
 */
function maybeAskReminderSub(trigger) { return _ask(trigger, KEY, null, null); }

/**
 * 家人一起养的通知攒一张票（加入申请、主人同意、发邀请这几个手势里调；同样必须在 tap 的同步流程里）。
 * 和到期提醒那组分开攒、分开节流：同一下点击里只调这一个，不和 maybeAskReminderSub 叠着调（一次点击只认第一个弹窗）。
 */
function maybeAskFamilySub(trigger) { return _ask(trigger, KEY_FAMILY, [TMPL_FAMILY], TMPL_FAMILY); }

function _ask(trigger, key, tmplIds, main) {
  const st = _read(key);
  if (!_shouldAsk(st)) return Promise.resolve(false);
  return _request(tmplIds, main).then((r) => {
    // 🔁 排 bug 4-21（2026-10-13）：根本没弹出来（fail：不在点击里调 / 模板没配 / 微信那边出错）不算「问过」——
    //   以前照样记 lastAskAt，接下来 20 小时一个手势都不再问，到期那天手上没票、一条也推不出去。
    //   只记一笔失败（排查用），下一个合格手势照常再试。
    if (!r.state) {
      _write(Object.assign({}, st, { lastFailAt: Date.now(), lastFailTrigger: String(trigger || ''), fails: (Number(st.fails) || 0) + 1 }), key);
      return false;
    }
    const next = Object.assign({}, st, {
      lastAskAt: Date.now(),
      lastTrigger: String(trigger || ''),
      asks: (Number(st.asks) || 0) + 1,
    });
    next.result = r.state;
    // 🔁 排 bug 3-4（2026-10-13）：扫牌那张票单独记——以前「TA 的权益」看的是回访提醒那张同意过没有，
    //   扫牌那张拒了 / 没配也显示「开着」。这一组（回访 + 扫牌）一起问，结果各记各的。
    if (!key || key === KEY) {
      const sc = (r.res && TMPL_SCAN && r.res[TMPL_SCAN]) || '';
      if (sc) {
        next.scanResult = sc;
        if (sc === 'accept') next.scanAccepts = (Number(st.scanAccepts) || 0) + 1;
      }
    }
    if (r.ok) {
      next.accepts = (Number(st.accepts) || 0) + 1;
      // 够快＝没弹窗＝用户勾过「不再询问」。一旦判定成立就不再回退：
      //   偶尔一次网络/渲染抖动把耗时拉长，不该把他打回"一天只问一次"。
      if (r.elapsed < SILENT_MS) next.silent = true;
    }
    _write(next, key);
    return r.ok;
  });
}

// 兼容旧调用点（AI 对话页）：语义就是"问一次"，现在统一走节流那条路。
function requestReminderSub() { return maybeAskReminderSub('legacy'); }

// 给界面用：这个用户是不是已经同意过（用来决定要不要显示"到期我提醒你"这类承诺文案）。
//   ⚠️ 只是"同意过"，不等于"手上还有票"——票会被推送用掉，真实余额只有微信知道。
//   所以这个值只配用来决定**语气**，绝不能拿去承诺"一定会收到"。
function hasEverAccepted() { return !!_read().accepts; }
// 扫牌那张票同意过没有（排 bug 3-4）。同样只配用来决定语气——票一次管一条，推完就没了。
function scanEverAccepted() { return !!_read().scanAccepts; }

// 现在点一下能不能真弹出订阅框（同步判断，必须在 tap 里先问它再决定：能弹就 maybeAskReminderSub，
//   弹不出来——关掉过 / 刚拒过一周内——就直接 wx.openSetting 让他自己去开；两件事都得在同一下点击里同步发起）。
//   身份牌页（pages/tags）挂了牌那张卡上「有人扫牌微信告诉你 · 去开 ›」用（首页 F 六.3；2026-10-14 从「我的」挪过去）。
function canAskNow() { return !!wx.requestSubscribeMessage && _shouldAsk(_read()); }

module.exports = { requestReminderSub, maybeAskReminderSub, maybeAskFamilySub, hasEverAccepted, scanEverAccepted, canAskNow, TMPL_GROWTH, TMPL_SCAN, TMPL_FAMILY };
