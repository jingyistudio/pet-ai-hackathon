/**
 * 业务接口封装 —— 一律走收口层 request.js（CLAUDE.md line 18）。
 *
 * 身份：生产用 callContainer 自动注入的 x-wx-openid 作主键（line 19），
 *      不接 code2Session、不使用 AppSecret。故此处无 wechatLogin。
 *      USE_CLOUD=false 的开发预览下后端可能 401，由页面回退 DEMO 处理。
 */
const { request, lastWriteAt } = require('./request');

let _meMem = null; // 最近一次拉回来的 /api/me：{ at, me }（只在内存里，小程序关掉就没了）
let _meFlight = null; // 正在路上的那一个 /api/me（两页前后脚都要时只发一次）
function getMe() {
  // 入场券（2026-10-11）：顺手记下「能不能不带牌新建」，建档页一进来就用（utils/entry-gate.js）。所有页拉 /api/me 都走这里。
  const sentAt = Date.now();
  const p = request('/api/me').then((me) => {
    try { require('./entry-gate').remember(me && me.canCreatePet); } catch (e) {}
    try { require('./social-slim').remember(me && me.socialSlim); } catch (e) {} // 社交减法开没开（utils/social-slim.js）
    if (me) _meMem = { at: sentAt, me };
    return me;
  });
  _meFlight = { at: sentAt, p };
  const clear = () => { if (_meFlight && _meFlight.p === p) _meFlight = null; };
  p.then(clear, clear);
  return p;
}
// 刚拉过的 /api/me（默认 60 秒内）直接用、不再发一次（2026-10-14 日常加载慢：从首页点「日常」时首页刚拉过）。
//   正在路上的那一个也直接等它（首页刚发、马上点进「我的」时不再发第二个）。
//   🔁 10-14 第二版：那之后发过「写」（建了宠物、绑了牌、记了一笔…，见 request.js lastWriteAt）就不算数，重拉。
//   要最新的（建完宠物、删了一只）照旧可以直接用 getMe()。
function getMeCached(maxAgeMs) {
  const age = maxAgeMs == null ? 60000 : maxAgeMs;
  const w = lastWriteAt();
  if (_meMem && Date.now() - _meMem.at < age && _meMem.at >= w) return Promise.resolve(_meMem.me);
  if (_meFlight && _meFlight.at >= w) return _meFlight.p;
  return getMe();
}
// 只读 GET 的同一套：同一个地址，默认 60 秒内拉过、之后没写过 → 直接用；正在路上 → 等同一个（2026-10-14 · 页面加载提速）。
//   失败不留（下次照常发）。只给「几页都要、又不常变」的用：家人名单、邀请名额、身份牌列表这种。
const _getMem = {};
function getCached(path, maxAgeMs) {
  const age = maxAgeMs == null ? 60000 : maxAgeMs;
  const c = _getMem[path];
  if (c && Date.now() - c.at < age && c.at >= lastWriteAt()) return c.p;
  const at = Date.now();
  const p = request(path);
  _getMem[path] = { at, p };
  p.catch(() => { if (_getMem[path] && _getMem[path].p === p) delete _getMem[path]; });
  return p;
}
// 照常现发一次，但把结果也记进上面那份（别的页 getCached 同一个地址时直接用这一次的）。
function getFresh(path) {
  const at = Date.now();
  const p = request(path);
  _getMem[path] = { at, p };
  p.catch(() => { if (_getMem[path] && _getMem[path].p === p) delete _getMem[path]; });
  return p;
}

// 公开主页：访客/NFC 打开时按 petId 拉宠物公开字段（无需登录态）。
// 后端公开接口就绪后只需对齐路径（收口于此处一行）。
// tagId=扫防丢牌进来时手里那块牌的 id：后端要用它核对「这块牌确实绑着这一只」，
//   核过了才给「打给主人」那颗按钮（见 lib/pet-contact.js）。没有就是普通分享链接。
// 社交减法开没开：扫牌 / 点链接进来的路人多半没拉过 /api/me，靠公开接口这一个字段记下（utils/social-slim.js）
function _slimFrom(r) { try { require('./social-slim').remember(r && r.socialSlim); } catch (e) {} return r; }
function getPublicPet(petId, tagId) {
  return request('/api/pet/public?petId=' + encodeURIComponent(petId || '')
    + (tagId ? '&tag=' + encodeURIComponent(tagId) : '')).then(_slimFrom);
}
// 路人自愿告诉主人「在哪里看到 TA」（2026-10-19）：o = { petId, tag | nfcToken, latitude, longitude, name, address }
function sendSighting(o) {
  return request('/api/pet/sighting', { method: 'POST', data: o || {} });
}
// 主人看最近几条（只主人）：{ items:[{id, latitude, longitude, name, address, at}], retainDays }
function getSightings(petId) {
  return request('/api/pet/sighting?petId=' + encodeURIComponent(petId || ''));
}
// 发位置之前的「单独同意」（2026-10-20 · 和收货地址同一个做法：位置存在境外，文案由服务端下发、按版本号固定）
//   getSightingConsent → { consent:{ kind, version, accepted, text:{title,paras,agree,decline,link,declineTip}, retainDays } }
//   acceptSightingConsent(version) 记下同意；版本过期回 409。没同意就 sendSighting → 428 consent_required
function getSightingConsent() {
  return request('/api/pet/sighting?action=consent', { method: 'POST', data: {} });
}
function acceptSightingConsent(version) {
  return request('/api/pet/sighting?action=consent', { method: 'POST', data: { accept: true, version: version } });
}
// 「新功能先问你」自愿留回访电话（2026-10-20 · 1.4.2；规矩见后台 lib/callback-phone.js）
//   getCallbackPhone → { ok, left, masked }（只给脱敏号）
//   getCallbackConsent / acceptCallbackConsent(version)：同一套单独同意（文案服务端下发、版本过期 409）
//   deleteCallbackPhone → { ok, left:false }
function getCallbackPhone() { return request('/api/me/callback-phone'); }
function getCallbackConsent() { return request('/api/me/callback-phone?action=consent', { method: 'POST', data: {} }); }
function acceptCallbackConsent(version) { return request('/api/me/callback-phone?action=consent', { method: 'POST', data: { accept: true, version: version } }); }
function saveCallbackPhone(phone) { return request('/api/me/callback-phone', { method: 'POST', data: { phone: phone } }); }
function deleteCallbackPhone() { return request('/api/me/callback-phone?action=delete', { method: 'POST', data: {} }); }
function adminListCallbackPhones() { return request('/api/admin/callback-phones', { header: _adminHeader() }); } // 管理员：openid 白名单 / 管理口令，同其它后台页
function getPublicPetByNfc(nfcToken) {
  return request('/api/pet/public?nfcToken=' + encodeURIComponent(nfcToken || '')).then(_slimFrom);
}

// 可扫小程序码：扫码直达该宠物 visitor 访客主页。返回 { ready, qrImage(data URL), scene, ... } 或 { needsConfig }。
function getPetQr(petId) {
  return request('/api/pet/qrcode?petId=' + encodeURIComponent(petId || ''));
}

// 主人自己的 NFC 写卡链接：后端生成并缓存微信官方 URL Link，不把 petId 直接暴露给 NFC Tools。
function getNfcLink(petId) {
  return request('/api/nfc/scheme?petId=' + encodeURIComponent(petId || ''));
}
function adminGetNfcLink(petId) {
  return request('/api/nfc/admin?petId=' + encodeURIComponent(petId || ''), { header: _adminHeader() });
}

// ── 寄养交接卡·限时链接/二维码（冷启动§C）─────────────────────────────
// 主人查当前有效交接 token 状态（不新建）。返回 { active, token, expiresAt }。
function getBoardingToken(petId) {
  return request('/api/pet/boarding-token?petId=' + encodeURIComponent(petId || ''));
}
// 主人生成/复用交接 token（默认 14 天，可传 days）。返回 { ok, token, expiresAt, created }。
function createBoardingToken(petId, days) {
  return request('/api/pet/boarding-token', { method: 'POST', data: { petId: petId || '', days: days } });
}
// 主人一键作废该宠物所有有效交接 token。返回 { ok, revoked }。
function revokeBoardingToken(petId) {
  return request('/api/pet/boarding-token', { method: 'POST', data: { petId: petId || '', revoke: true } });
}
// 寄养店/寄养人打开交接卡（公开只读）：优先 token（限时），petId 为主人自己预览兼容。
// 返回 { ready, name, avatar, boarding, expiresAt } 或 { ready:false, expired:true }。
function getBoardingCard(opts) {
  opts = opts || {};
  const qs = opts.token ? ('token=' + encodeURIComponent(opts.token)) : ('petId=' + encodeURIComponent(opts.petId || ''));
  return request('/api/pet/boarding?' + qs);
}
// 交接卡二维码（扫码直达只读交接页 pages/care/care）。返回 { ready, qrImage } 或 { needsConfig }。
function getBoardingQr(token) {
  return request('/api/pet/qrcode?purpose=boarding&token=' + encodeURIComponent(token || ''));
}
// 寄养专用 AI「问问 TA」沙箱（NEXT-1）：寄养人凭 token 问怎么照顾这只，只答卡上已有信息、绝不读私密日记。
//   messages=[{role:'user'|'assistant', content}]，须以用户提问结尾；code=进页静默 wx.login 拿的（内容安全用，可空）。
//   返回 { ok, reply, urgent } 或 { ok:false, reason:'expired'|'limit'|'ai_unavailable' }。超时放宽(豆包生成要几秒)。
function boardingAssistantChat(token, messages, code) {
  return request('/api/pet/boarding-assistant', { method: 'POST', data: { token: token || '', messages: messages || [], code: code || '' }, timeout: 40000 });
}
// 「我帮看的」临时货架（NEXT-2）：把帮朋友看的宠物放进/移出「我的」页独立货架（纯引用·token 同寿命）。
//   加入=POST，需登录(requireAuth)；移除=DELETE。返回 { ok } 或 { ok:false, reason:'expired' }。
//   getMe() 顶层 watching 数组即货架内容（JOIN token 实时判活，作废/过期自动消失）。
function watchPet(token) {
  return request('/api/pet/watch', { method: 'POST', data: { token: token || '' } });
}
function unwatchPet(token) {
  return request('/api/pet/watch', { method: 'DELETE', data: { token: token || '' } });
}
//   code＝点「记好了」那一刻静默 wx.login 拿的（后端内容安全用，可空——零登录看卡的规矩不破）。
//   返回 { ok, note } 或 { ok:false, reason:'expired'|'security', error }；什么都没填 → 400（reject，err.status=400）。
function addCareNote(token, note, code) {
  note = note || {};
  return request('/api/pet/care-note', { method: 'POST', data: { token: token || '', items: note.items || {}, text: note.text || '', label: note.label || '', code: code || '' } });
}
// 卡上「这几天的照看记录」（凭卡看，几个朋友互相看得到）。返回 { ok, items } 或 { ok:false, reason:'expired' }。
function getCareNotes(token) {
  return request('/api/pet/care-note?token=' + encodeURIComponent(token || ''));
}
// 主人看全部（含已隐藏的，带 hidden）；before＝上一页带回来的 nextBefore。返回 { ok, items, nextBefore }。
function getOwnerCareNotes(petId, before) {
  return request('/api/pet/care-note?petId=' + encodeURIComponent(petId || '') + (before ? '&before=' + encodeURIComponent(before) : ''));
}
// 主人隐藏 / 恢复一条。返回 { ok, id, hidden }。
function setCareNoteHidden(petId, id, hidden) {
  return request('/api/pet/care-note', { method: 'POST', data: hidden ? { petId: petId || '', hide: id } : { petId: petId || '', show: id } });
}

// 邀请制(冷启动 §A)：GET 我的名额/已邀请数；POST 落地页静默接受邀请(建立 inviter→invitee 关系)。
// 🔴 红线：接受邀请不给邀请人任何生成次数/积分，只是社交反馈(见 pet.js 已邀请 N 位提示)。
function getInviteInfo() {
  return request('/api/invite');
}
// 「我的」那行「你还有 N 个名额」：不急、不常变 → 60 秒内、之后没写过就不再发（2026-10-14）
function getInviteInfoCached() {
  return getCached('/api/invite');
}
function acceptInvite(inviterId) {
  return request('/api/invite', { method: 'POST', data: { inviterId: inviterId } });
}
// 全封闭邀请制大门(方案A)：GET 我是不是 member { member, via:'invite'|'legacy'|null }。
//   member = 被邀请过 or 已有宠物(存量豁免)；兑码不开门(码=门内福利)；只管"能不能进"，与生成额度无关。
function getCircleStatus() {
  return request('/api/circle');
}
// 旋钮②点名加码(管理员·全封闭门 §三/§四)：给某用户设邀请名额(users.invite_quota)。只改这一个字段。
//   who 长得像 uuid → 按 userId 传；其它非空 → 按 openid 传（后端经 user_identities 反查）；
function adminSetInviteQuota(who, quota) {
  const data = { quota: quota };
  if (!who) data.me = true;
  else if (/^[0-9a-f-]{36}$/i.test(who)) data.userId = who;
  else data.openid = who;
  return request('/api/admin/invite-quota', { method: 'POST', header: _adminHeader(), data: data });
}

// 候补/意向线索落库 /api/leads（后端允许匿名，body 至少含 contact；source 标来源如 'beta_waitlist'）。
function createLead(payload) {
  return request('/api/leads', { method: 'POST', data: payload || {} });
}

// 收藏一张主页：记真实社交收藏计数；返回应含最新 collected。
function collectPet(petId) {
  return request('/api/pet/collect', { method: 'POST', data: { petId: petId } });
}
function followPet(petId, following) {
  return request('/api/pet/follow', { method: 'POST', data: { petId: petId, following: following !== false, source: 'visitor' } });
}
function getFollows() {
  return request('/api/follows');
}
function getCollections() {
  return request('/api/collections');
}

// 落库「我的宠物」到后端（候选接受时调）。后端按 openid 建/取宠物，返回真实 petId，
// 供分享深链直达真主页（非 DEMO）。后端已存在则返回 created:false + 既有 pet。
// 失败(无登录态/开发预览)由调用方静默降级为本地记录。
function createPet(payload) {
  return request('/api/pets', { method: 'POST', data: payload || {} });
}

// 更新「我的宠物」字段（如主人选的空间场景 scene），仅本人可改（后端按 openid 校验）。
function updatePet(petId, payload) {
  return request('/api/pets/' + encodeURIComponent(petId || ''), { method: 'PATCH', data: payload || {} });
}
// 健康记录按条写（2026-09-30 · 家人一起养第二期 2a）：ops＝[{op:'upsert',kind,entry} | {op:'remove',id} | {op:'set',field,value}]
//   回 { ok, health }。老后台没有这个口子会 404 → utils/pet-records.js 退回整份写。
function healthOps(petId, ops) {
  return request('/api/pet/health', { method: 'POST', data: { petId: petId || '', ops: ops || [] } });
}

// 删除「我的宠物」（编辑主页最底「删除」用）。仅本人可删（后端按 openid 校验），删完分享深链/照护卡链接一并失效。
function deletePet(petId) {
  return request('/api/pets/' + encodeURIComponent(petId || ''), { method: 'DELETE' });
}

// 主人联系方式(用户级,换设备不丢)：GET 取 / POST 存。owner-info 页改即存同步;寄养交接卡后端读它保证号码最新。
function getOwnerContact() {
  return request('/api/owner', { method: 'GET' });
}
// 身份牌页「走丢了别人扫一下能打给你」那行只要知道填没填电话：60 秒内、之后没写过（改主人信息是写）就不再问（2026-10-14）
function getOwnerContactCached() {
  return getCached('/api/owner');
}
function saveOwnerContact(owner) {
  return request('/api/owner', { method: 'POST', data: owner || {} });
}

// P0-4 让 AI 帮 TA 写一句「灵魂小传」（豆包文本）。只生成草稿、不落库；用户在编辑主页里看过/可改后保存才持久化。
function genPetBio(petId) {
  return request('/api/pet/bio', { method: 'POST', data: { petId: petId || '' } });
}

// AI 助手 v0（CONTENT_AI_SYSTEM_SPEC §6）：带最近几轮对话问「懂你家这只」的健康小助手。
// messages=[{role:'user'|'assistant', content}]，须以用户提问结尾。返回 { ok, reply, record, memory }；
// record=顺手记建议({kind:'diary'|'health', text})或 null；memory=TA 这轮记住的事({id,text})或 null。
// 仅宠物主人可调。超时放宽(豆包生成要几秒)。
function assistantChat(petId, messages) {
  return request('/api/pet/assistant', { method: 'POST', data: { petId: petId || '', messages: messages || [] }, timeout: 40000 });
}

// 「TA 记得的事」：读全部（主人手写的记忆卡 + 聊天里 TA 自己记住的）。
//   ⚠️ 走 /api/pet/assistant 而不是 /api/pet/memories——后者被「TA 的声音」白名单挡着，
//      普通用户调只会拿到 available:false，等于「TA 记住的事主人自己看不到也删不掉」。
function assistantMemories(petId) {
  return request('/api/pet/assistant', { method: 'POST', data: { petId: petId || '', action: 'memories' } });
}
// 「不用记这件事」：撤销一条（当场撤，或从列表里删）。
function assistantForget(petId, id) {
  return request('/api/pet/assistant', { method: 'POST', data: { petId: petId || '', forget: id || '' } });
}

// 「TA 的品种小档案」：36 品种 × 四阶段 + 权威出处（后端纯查表，内容是公开常识、可放心缓存）。
function getBreedCare(petId) {
  return request('/api/pet/breed-care?petId=' + encodeURIComponent(petId || ''));
}

// 主动养护提醒「豆豆的提醒」：GET 结算(算成长里程碑+生成招呼)+返回列表；POST 标记全部已读。
function getPetReminders(petId) {
  return request('/api/pet/reminders?petId=' + encodeURIComponent(petId || ''), { timeout: 40000 });
}
function markPetRemindersRead(petId) {
  return request('/api/pet/reminders', { method: 'POST', data: { petId: petId || '', action: 'read' } });
}

// 宠物第一人称“和 TA 聊聊”：默认后端关闭，只有白名单成年主人显式开启后才可用。
function getVoiceProfile(petId) {
  return request('/api/pet/voice?petId=' + encodeURIComponent(petId || ''));
}
function saveVoiceProfile(petId, profile) {
  return request('/api/pet/voice', { method: 'PUT', data: { petId: petId || '', profile: profile || {} } });
}
function voiceChat(petId, messages) {
  return request('/api/pet/voice-chat', { method: 'POST', data: { petId: petId || '', messages: messages || [] }, timeout: 40000 });
}
function addPetMemory(petId, memory) {
  return request('/api/pet/memories', { method: 'POST', data: { petId: petId || '', memory: memory || {} } });
}
function deletePetMemory(petId, id) {
  return request('/api/pet/memories', { method: 'DELETE', data: { petId: petId || '', id: id || '' } });
}

// 永久领养/转接：默认后端关闭，只在白名单内测时出现。邀请持有人只会看到
// 宠物身份预览和资料数量，正式管理权必须经双方确认、冷静期和原主人最终确认。
function getPetTransfers(petId) {
  return request('/api/pet/transfer?petId=' + encodeURIComponent(petId || ''));
}
// 「交接开没开」只决定删除那一步要不要先分岔：「我的」、「照顾 TA」都问，60 秒内、之后没写过就不再问（2026-10-14）
function getPetTransfersCached(petId) {
  return getCached('/api/pet/transfer?petId=' + encodeURIComponent(petId || ''));
}
function getPetTransferInvite(token) {
  return request('/api/pet/transfer?token=' + encodeURIComponent(token || ''));
}
function createPetTransfer(petId, scope, recipientUserId) {
  return request('/api/pet/transfer', { method: 'POST', data: { op: 'create', petId: petId || '', scope: scope || {}, recipientUserId: recipientUserId || '' } });
}
function acceptPetTransfer(token) {
  return request('/api/pet/transfer', { method: 'POST', data: { op: 'accept', token: token || '' } });
}
function cancelPetTransfer(transferId, reason) {
  return request('/api/pet/transfer', { method: 'POST', data: { op: 'cancel', transferId: transferId || '', reason: reason || 'cancelled' } });
}
function completePetTransfer(transferId) {
  return request('/api/pet/transfer', { method: 'POST', data: { op: 'complete', transferId: transferId || '' } });
}

// 会动主页视频（图生视频，异步）。完整链路(压蓝底→Seedance→抠蓝→去边→规格化→合成场景)
// 由云托管 worker 跑 tools/pet-video-pipeline/gen-fullchain.mjs；本接口建任务 + 轮询取最终视频 URL。
function requestPetVideo(imageUrl, opts) {
  opts = opts || {};
  // 带 petId → 后端按宠物计数限流(成本闸门)；超限返回 { status:'limit', error }。
  return request('/api/genai/video', { method: 'POST', data: { imageUrl: imageUrl, petId: opts.petId || '', prompt: opts.prompt || '', fast: !!opts.fast } });
}
// 只叫醒加工厂、先不派活（打开「教 TA 新把戏」半屏那一刻打一枪）。
//   那台服务平时缩到 0，叫醒要 30~45s；用户读完那屏再点，它多半已经站起来了。
//   不碰宠物、不扣名额、不花钱；失败一律吞掉（这只是抢时间，不是必须成功的一步）。
function warmPetVideo() {
  return request('/api/genai/video', { method: 'POST', data: { warm: true }, timeout: 8000 }).catch(function () {});
}
function pollPetVideo(taskId) {
  return request('/api/genai/task?id=' + encodeURIComponent(taskId || ''));
}
// 生成失败/超时 → 请求退还 1 次额度。带 taskId，后端反查 worker 真失败才退（防刷）。放弃挑选不调此（算用掉）。
function refundPetVideo(petId, taskId) {
  return request('/api/genai/video', { method: 'POST', data: { petId: petId || '', taskId: taskId || '', refund: true } });
}

// ── 阶段3「附近」 ─────────────────────────────────────────────
// 附近的公开宠物列表。带上本机刚粗化的 geohash(粗网格)取最新结果；不带则后端用已存的粗略位置。
// 🔒 只传 geohash 粗网格，绝不传精确经纬度。返回 { items, posts, needLocation, selfEnabled }。
function getNearby(geohash) {
  return request('/api/nearby' + (geohash ? '?geohash=' + encodeURIComponent(geohash) : ''));
}
// 上报本人【粗略位置】(geohash 前缀)并开启附近。label=可选城市文案(手选城市时带)。
function saveNearbyLocation(geohash, label) {
  return request('/api/nearby?action=location', { method: 'POST', data: { geohash: geohash || '', label: label || '' } });
}
// 读附近开关：{ enabled, hasLocation, label, updatedAt }。
function getNearbySettings() {
  return request('/api/nearby?action=settings');
}
// 开/关附近。关=不参与匹配并清空已存位置。
function setNearbySettings(enabled) {
  return request('/api/nearby?action=settings', { method: 'POST', data: { enabled: enabled !== false } });
}

// ── 订单 / 支付 ──────────────────────────────────────────────
// 后端权威下单（金额按 products.js 计算，忽略客户端金额）。
//   单件：body={ skuId, contact, name, address, options, petId }
// 返回 { ok, order:{ id, orderNo, ... }, devMode }。devMode=true 表示后端未配商户号（用 confirmDevOrder 模拟）。
function createOrder(payload) {
  return request('/api/orders?action=create', { method: 'POST', data: payload || {} });
}
// 发起支付。小程序返回 { mode:'jsapi', payParams:{...} }（喂给 wx.requestPayment）。
function payOrder(orderId, channel) {
  return request('/api/orders?action=pay', { method: 'POST', data: { orderId: orderId, channel: channel || 'wechat' } });
}
// 支付成功后查单确认（权威标记已付）。返回 { ok:true, order } 或 { ok:false, pending:true }。
function confirmOrder(orderId) {
  return request('/api/orders?action=confirm', { method: 'POST', data: { orderId: orderId } });
}
// 尾款（预约金模式）：客服确认款式后生成尾款单，用户在小程序里付掉。
// 走的是同一张订单的第二笔支付，微信侧商户单号是 `<订单号>-B`（见 lib/payments.js）。
function payOrderBalance(orderId) {
  return request('/api/orders?action=balance-pay', { method: 'POST', data: { orderId: orderId } });
}
function confirmOrderBalance(orderId) {
  return request('/api/orders?action=balance-confirm', { method: 'POST', data: { orderId: orderId } });
}
// 后台归档／取消归档：把内测老单从订单管理列表里收起来（数据不删，「已归档」页签可翻回）。
function adminArchiveOrder(orderId, on) {
  return request('/api/orders?action=archive', { method: 'POST', header: _adminHeader(), data: { orderId: orderId, on: on !== false } });
}
// 客服后台：给一张已付预约金的单生成尾款单。cents 不传＝用快照里算好的尾款。
function adminOpenBalance(orderId, cents, note) {
  const data = { orderId: orderId };
  if (cents != null) data.cents = cents;
  if (note) data.note = note;
  return request('/api/orders?action=balance-open', { method: 'POST', data: data, header: _adminHeader() });
}
// 开发模式模拟支付成功（仅后端 devMode 下可用，生产返回 403）。
function confirmDevOrder(orderId, channel) {
  return request('/api/orders?action=confirm-dev', { method: 'POST', data: { orderId: orderId, channel: channel || 'wechat' } });
}
function getOrders() {
  return request('/api/orders');
}
// 单个订单详情（真值：状态/发货信息/退款状态）。返回 { order }。
function getOrder(orderId) {
  return request('/api/orders?id=' + encodeURIComponent(orderId || ''));
}
// 按订单号查（订单详情页深链参数是 orderNo / 微信账单深链 order_num 同形，不必先拉列表再本地过滤）。
function getOrderByNo(orderNo) {
  return request('/api/orders?no=' + encodeURIComponent(orderNo || ''));
}
function refundOrder(orderId, reason) {
  return request('/api/orders?action=refund', { method: 'POST', data: { orderId: orderId, reason: reason || '' } });
}
// T-ORD 取消未支付订单（不想买了）：只能取消 pending_pay，已支付请走 refundOrder。
function cancelOrder(orderId) {
  return request('/api/orders?action=cancel', { method: 'POST', data: { orderId: orderId } });
}
// T-ORD 确认收货：shipped→delivered。
// via='wx'：微信官方确认收货组件（wx.openBusinessView weappOrderConfirm）回来之后，后台会再向微信核一遍才改状态（2026-10-18）。
function confirmReceiptOrder(orderId, via) {
  const data = { orderId: orderId };
  if (via) data.via = via;
  return request('/api/orders?action=confirm-receipt', { method: 'POST', data: data });
}
// 官方确认收货组件要的微信支付单号（只给本人、已发货的单）。返回 { ok, transactionId }。
function getConfirmInfo(orderId) {
  return request('/api/orders?action=confirm-info', { method: 'POST', data: { orderId: orderId } });
}
// 订单详情里的「物流」一行：快递公司 + 单号 + 微信物流消息给的运单状态。返回 { carrier, trackingNo, bound, state, text }。
function getOrderLogistics(orderId) {
  return request('/api/orders?action=logistics', { method: 'POST', data: { orderId: orderId } });
}
// 收货地址的「单独同意」（2026-10-18）：文案由服务端下发、按版本号固定。
//   getAddressConsent → { consent:{ kind, version, accepted, text:{title,paras,agree,decline,link,declineTip}, retainDays } }
//   acceptAddressConsent(version) 记下同意；版本过期回 409（页面重新拉最新文案再弹）。
function getAddressConsent() {
  return request('/api/orders?action=consent', { method: 'POST', data: {} });
}
function acceptAddressConsent(version) {
  return request('/api/orders?action=consent', { method: 'POST', data: { accept: true, version: version } });
}
// 给已有订单补 / 改收货地址（付款后、发货前）。addr={ name, phone, detail }；先要有同意记录，没有回 428。
function setOrderAddress(orderId, addr) {
  addr = addr || {};
  return request('/api/orders?action=address', { method: 'POST', data: { orderId: orderId, name: addr.name, contact: addr.phone, address: addr.detail } });
}
// T-ORD 删除订单：仅本人列表隐藏(不真删记录)；后端只放行终态/已付虚拟商品单，别的单会 409。
function deleteOrder(orderId) {
  return request('/api/orders?action=delete', { method: 'POST', data: { orderId: orderId } });
}
// reason 只能是 utils/order-status.js AFTERSALE_REASONS 里的字（后端逐字校验）。钱退不退由商家在后台判。
function applyAftersale(orderId, kind, reason) {
  return request('/api/orders?action=aftersale-apply', { method: 'POST', data: { orderId: orderId, kind: kind, reason: reason } });
}
// 无理由退货第三步：买家填寄回的快递（商家同意退货之后才能填）
function submitReturnShip(orderId, carrier, trackingNo) {
  return request('/api/orders?action=return-ship', { method: 'POST', data: { orderId: orderId, carrier: carrier, trackingNo: trackingNo } });
}
function withdrawAftersale(orderId) {
  return request('/api/orders?action=aftersale-withdraw', { method: 'POST', data: { orderId: orderId } });
}

// ── 真实照片公开社交（执行端 A：广场 feed / 发帖 / 宫格 / 赞·藏 / 举报 / 后台）───────────
// 广场 feed：tab='recommend'|'follow'；before=分页游标(上一页最后一条 createdAt)。返回 { items, nextBefore }。
function getFeed(tab, before) {
  const qs = [];
  if (tab) qs.push('tab=' + encodeURIComponent(tab));
  if (before) qs.push('before=' + encodeURIComponent(before));
  return request('/api/posts' + (qs.length ? '?' + qs.join('&') : ''));
}
// 某宠物的公开动态宫格（访客主页 A-4）。
function getPetPosts(petId, before) {
  return request('/api/posts?petId=' + encodeURIComponent(petId || '') + (before ? '&before=' + encodeURIComponent(before) : ''));
}
// 我的动态（含审核中/未过，带状态标签）。
function getMyPosts() { return request('/api/posts?mine=1'); }
// 单条动态详情。
function getPostDetail(postId) { return request('/api/posts/detail?id=' + encodeURIComponent(postId || '')); }
// 评论：列表 / 发 / 删自己的。
function getComments(postId) { return request('/api/posts/comments?postId=' + encodeURIComponent(postId || '')); }
function addComment(postId, text) { return request('/api/posts/comments', { method: 'POST', data: { postId: postId, text: text || '' } }); }
function deleteComment(commentId) { return request('/api/posts/comments?id=' + encodeURIComponent(commentId || ''), { method: 'DELETE' }); }
// 发帖：{ petId, images:[url], text, tags }。红线：文本后端先过审、图默认隐藏待回调 pass；不返任何奖励。
function publishPost(payload) { return request('/api/posts', { method: 'POST', data: payload || {} }); }
// 删自己的帖。
function deletePost(postId) { return request('/api/posts?id=' + encodeURIComponent(postId || ''), { method: 'DELETE' }); }
// 独立公开动态(无私密日记副本)的公开⟷私密切换：不重传图/不重新送审，只翻可见范围。
function setPostVisibility(postId, visibility) { return request('/api/posts', { method: 'PATCH', data: { id: postId, visibility } }); }
// 作者改文字（2026-10-22 · 1.4.2 ②）：只改标题 + 正文，照片不动；后台重新过文字检测，不过回 422（message 是人话）。
function editPost(postId, fields) { const f = fields || {}; return request('/api/posts', { method: 'PATCH', data: { id: postId, edit: true, title: f.title || '', text: f.text || '' } }); }
// 把本领做成动作（2026-10-08 技能动画批 · 后台 api/genai/skill.js）：{ petId, skills:[本领名] } →
//   { taskId:'skill:…', skills, left } / { taskId, resumed } / { status:'locked'|'limit'|'need_idle'|'warming'|… }。
//   做好没：轮询 /api/genai/task?id=skill:… → { status:'running'|'succeeded'|'failed', clips:{本领名:{webp,gif}}, failed:[本领名] }。
function makeSkillClips(petId, skills) { return request('/api/genai/skill', { method: 'POST', data: { petId: petId, skills: skills || [] } }); }
function pollSkillTask(taskId) { return request('/api/genai/task?id=' + encodeURIComponent(taskId || '')); }
// 置顶 / 取消置顶（2026-10-07 入场券批 E · 只有主人；满 3 条回 409 pin_full）。
function setPostPinned(postId, pinned) { return request('/api/posts', { method: 'PATCH', data: { id: postId, pinned: !!pinned } }); }
// 私密日记一页（pet_logs，20 条一页；首页日常流里「只有你」那几条从这里来，和 components/my-timeline 同一个口子）。
function getPetLogs(petId, page) { return request('/api/logs?petId=' + encodeURIComponent(petId || '') + '&page=' + (Number(page) || 0)); }
// 今天的打卡（2026-10-07 入场券批 F · api/pet/checkin.js）：GET 拿格子；op=check / undo / kinds。
//   老后台没有这个接口 → 404 → 调用方把打卡那一排整块藏起来，不摆点了没反应的卡。
// 首页拉的是现在的（getFresh，顺手记下）；「照顾 TA」那行「每天的（打卡）」用 60 秒内首页拉过的那份（2026-10-14）。
//   打卡 / 撤销都是「写」，写过就不算数（request.js lastWriteAt）。
function getCheckins(petId) { return getFresh('/api/pet/checkin?petId=' + encodeURIComponent(petId || '')); }
function getCheckinsCached(petId) { return getCached('/api/pet/checkin?petId=' + encodeURIComponent(petId || '')); }
function checkinOp(petId, op, extra) { return request('/api/pet/checkin', { method: 'POST', data: Object.assign({ petId: petId, op: op }, extra || {}) }); }
function likePost(postId, on) { return request('/api/posts/like', { method: 'POST', data: { postId: postId, on: on !== false } }); }
function favPost(postId, on) { return request('/api/posts/fav', { method: 'POST', data: { postId: postId, on: on !== false } }); }
function getReportReasons() { return request('/api/posts/report'); }
// 举报理由的「展示层」：wx.showActionSheet 的 itemList 上限 6 项，超了面板整个不弹、不报错、不回调
//   → 举报链路会静默全线失效（2026-08-07 体检实锤：广场与动态详情两处都直接把 11 类传了进去）。
//   后端 REPORT_REASONS 那 11 类要与对外《处置说明》、公约第四条逐字一致，不能删；所以截断只在这里做：
//   取前 5 类高频 + 永远保底的「其它违规」，长尾情况用户照样报得上来。
//   三个调用点一律共用本函数——这份清单此前被抄了 4 份（后端 1 + 前端 3），是漏改复发的根源。
const REPORT_FALLBACK = '其它违规';
const REPORT_REASONS_LOCAL = ['违法违规/危害国安', '色情低俗', '暴力血腥/虐待动物', '违禁品/非法交易', '诈骗/传销/虚假宣传', '侵权盗图', '广告导流', '骚扰辱骂/网暴', '涉未成年人不当', '危险喂养/错误用药', REPORT_FALLBACK];
function reportSheetItems(list) {
  const all = (Array.isArray(list) && list.length) ? list : REPORT_REASONS_LOCAL;
  return all.filter((x) => x && x !== REPORT_FALLBACK).slice(0, 5).concat([REPORT_FALLBACK]);
}
// 面板没弹出来时别静默——用户点「取消」也走 fail，要把 cancel 摘掉，否则一取消就弹提示。
function sheetFailToast(e) {
  const msg = (e && e.errMsg) || '';
  if (msg.indexOf('cancel') >= 0) return;
  wx.showToast({ title: '没能打开，再试一下～', icon: 'none' });
}
function reportPost(postId, reason, detail, commentId) {
  return request('/api/posts/report', { method: 'POST', data: { postId: postId, reason: reason || '', detail: detail || '', commentId: commentId || '' } });
}
// 动态配图上传：走现有 media/upload，assetType='post_image'（公开 + 送内容安全，但不改宠物头像）。
function uploadPostImage(petId, dataUrl) {
  return request('/api/media/upload', { method: 'POST', data: { petId: petId, dataUrl: dataUrl, assetType: 'post_image' } });
}
// 自定义首页/主页背景上传：走 media/upload，assetType='home_bg'（公开→访客主页同背景 + 送内容安全，但不改宠物头像）。
//   返回公网 url；调用方拿到后 PATCH pet.scene=url 落库(owner/visitor 共用 scene 渲背景)。
//   assetType='generated_image' 是刻意选的：这个类型在 api/media/upload.js 里
//   ① 会被当成「宠物的脸」→ 自动更新 pets.image_url（不用再单独 PATCH 一次）
//   ② 走公开图 + 自动送内容安全（用户传的图属于 UGC，必须过审）
//   ③ 2026-08-10 起服务端会顺手抠成透明 PNG（不抠的话舞台上是一块方的）
//   ⚠️ 换形象会清掉会动版（后端既有逻辑），调用方要在文案里说清。
// 这只宠物历史上用过的形象图（换回以前那版用）。数据来自 media_assets，后端按
//   pet_id + owner_id 双条件过滤、剔除审核不通过的、去重后最多回 12 张（新→旧）。
function getPetImageHistory(petId) {
  return request('/api/pets?history=' + encodeURIComponent(petId), { method: 'GET' });
}

function uploadPetAvatar(petId, dataUrl) {
  //   ⚠️ 160s 不是随便定的：服务端为这个类型会【同步抠图】，而抠图服务缩容到 0，
  //   冷启动最坏 60s×2。默认 60s 会在服务端还在跑的时候就放弃——用户看到「没换上」，
  //   过一分钟头像其实变了。口径对齐出图页 generating.js 的 GEN_TIMEOUT。
  return request('/api/media/upload', { method: 'POST', timeout: 160000, data: { petId: petId, dataUrl: dataUrl, assetType: 'generated_image' } });
}

function uploadHomeBg(petId, dataUrl) {
  return request('/api/media/upload', { method: 'POST', data: { petId: petId, dataUrl: dataUrl, assetType: 'home_bg' } });
}
// 便便记录的照片（2026-08-09）：**私域**，走 assetType='diary_photo' —— 跟私密日记照同一条路：
//   落 COS 的 /private/ 前缀 + 私有 ACL，返回的是 **COS key 不是公网直链**（r.key），库里也存 key。
//   🔴 绝不能用 post_image：那是公开图，会被广场/主页读到——便便照片出现在主页上是灾难级事故。
function uploadPoopPhoto(petId, dataUrl) {
  return request('/api/media/upload', { method: 'POST', data: { petId: petId, dataUrl: dataUrl, assetType: 'diary_photo' } });
}
// 私域 key → 短时展示链接（一次最多 30 个）。挂在 pets.profile 里的私密照片（便便记录）要显示时用它，
//   因为 /api/me 只吐原始 profile、不签名。返回 { urls: { key: url } }，签不出的键直接缺席。
function signMediaKeys(keys) {
  return request('/api/media/sign', { method: 'POST', data: { keys: Array.isArray(keys) ? keys.slice(0, 30) : [] } });
}
// 举报后台（管理员）：带管理口令头 X-Admin-Key（存 mm_admin_key）；或后端按 openid 白名单放行。
function _adminHeader() {
  let key = '';
  try { key = wx.getStorageSync('mm_admin_key') || ''; } catch (e) {}
  return key ? { 'X-Admin-Key': key } : {};
}
function adminListPosts(view) {
  return request('/api/posts/admin?view=' + encodeURIComponent(view || 'reports'), { header: _adminHeader() });
}
function adminActPost(postId, op) {
  return request('/api/posts/admin', { method: 'POST', header: _adminHeader(), data: { postId: postId, op: op } });
}
function adminListOrders(status, before) {
  const qs = [];
  if (status) qs.push('status=' + encodeURIComponent(status));
  if (before) qs.push('before=' + encodeURIComponent(before));
  return request('/api/orders/admin' + (qs.length ? '?' + qs.join('&') : ''), { header: _adminHeader() });
}
function adminShipOrder(orderId, carrier, trackingNo) {
  return request('/api/orders/admin', { method: 'POST', header: _adminHeader(), data: { op: 'ship', orderId: orderId, carrier: carrier, trackingNo: trackingNo } });
}
function adminRefundOrder(orderId, reason) {
  return request('/api/orders/admin', { method: 'POST', header: _adminHeader(), data: { op: 'refund', orderId: orderId, reason: reason || '' } });
}
// 马上问一次微信退款进度 / 已发货的单重新告诉微信 / 标成测试单（只限 ¥1 以内、已付未发货）。
// returnTo：同意「无理由退货」时必填的寄回地址（收件人 电话 地址）；同意取消 / 退款时不用传
function adminApproveAftersale(orderId, returnTo) {
  const data = { orderId: orderId };
  if (returnTo) data.returnTo = returnTo;
  return request('/api/orders?action=aftersale-approve', { method: 'POST', header: _adminHeader(), data: data });
}
// 后台「查一下物流」：马上问一次微信（不走缓存），结果记进订单
function adminCheckLogistics(orderId) {
  return request('/api/orders?action=logistics-admin', { method: 'POST', header: _adminHeader(), data: { orderId: orderId } });
}
// 无理由退货第四步：货寄回来了、看过没问题 → 确认收到并退款（钱在这一步才放）
function adminReturnReceived(orderId) {
  return request('/api/orders?action=return-received', { method: 'POST', header: _adminHeader(), data: { orderId: orderId } });
}
function adminRejectAftersale(orderId, reason) {
  return request('/api/orders?action=aftersale-reject', { method: 'POST', header: _adminHeader(), data: { orderId: orderId, reason: reason || '' } });
}
function adminSyncRefund(orderId) {
  return request('/api/orders?action=refund-sync', { method: 'POST', header: _adminHeader(), data: { orderId: orderId } });
}
function adminShipResync(orderId) {
  return request('/api/orders?action=ship-resync', { method: 'POST', header: _adminHeader(), data: { orderId: orderId } });
}
function adminMarkTest(orderId) {
  return request('/api/orders?action=mark-test', { method: 'POST', header: _adminHeader(), data: { orderId: orderId } });
}
// 运营数据看板(冷启动 §B)：同一套 X-Admin-Key/openid 白名单鉴权；只回聚合数字，不含个人信息。
function getAdminStats() {
  return request('/api/admin/stats', { header: _adminHeader() });
}
// 用户漏斗（2026-10-13）：从开张到现在、排掉内部号的 7 个数 +「看着像内部号」名单。只读、只给管理员。
function getAdminFunnel() {
  return request('/api/admin/funnel', { header: _adminHeader() });
}
// 账号注销（数据删除权）：彻底删除本人宠物/动态/关注收藏点赞/账号。不可逆，调用前须二次确认。
function deleteAccount() { return request('/api/account', { method: 'DELETE' }); }

// ── 帮助与反馈 ────────────────────────────────────────────────────────────────────
function submitFeedback(data) {
  const d = data || {};
  return request('/api/feedback', {
    method: 'POST',
    data: {
      kind: d.kind || 'other',
      text: d.text || '',
      contact: d.contact || '',
      phoneOs: d.phoneOs || '',
      fromPage: d.fromPage || '',
      appVersion: d.appVersion || '',
    },
  });
}
// 收件箱（管理员）：同一套 X-Admin-Key / openid 白名单鉴权。view: open|done|all；before=后端给的翻页游标。
function adminListFeedback(view, before) {
  const qs = ['view=' + encodeURIComponent(view || 'open')];
  if (before) qs.push('before=' + encodeURIComponent(before));
  return request('/api/feedback/admin?' + qs.join('&'), { header: _adminHeader() });
}
// 未处理条数：管理后台入口上那个小红点用，只回一个数字。
function adminFeedbackCount() {
  return request('/api/feedback/admin?view=count', { header: _adminHeader() });
}
function adminActFeedback(id, op) {
  return request('/api/feedback/admin', { method: 'POST', header: _adminHeader(), data: { id: id, op: op } });
}

// ── 社交回音闭环 T-ECHO ────────────────────────────────────────────────────────────
// 「最近的问候」＝一条端点吃三件事：列表 / 未读 / 推已读水位（server.js 只登记了 /api/social/inbox 一条）。
// before = 上一页最后一条的游标串，后端原样发回来的，别自己拼。
function getInbox(before) {
  return request('/api/social/inbox' + (before ? '?before=' + encodeURIComponent(before) : ''));
}
// 未读只回 { n, capped }；调用方自己做 60s 缓存，别在每个 onShow 直打（底栏挂在 4 个页面上）。
function getInboxUnread() { return request('/api/social/inbox?view=unread'); }
// kind: all | like | comment | follow —— 三类各有各的水位，进哪一栏只清哪一栏。
function readInbox(kind) {
  return request('/api/social/inbox', { method: 'POST', data: { action: 'read', kind: kind || 'all' } });
}
// 谁给这条动态点了心心：数字一直公开，名单只有作者本人拿得到（非作者后端返回 403）。
function getPostLikers(postId, before) {
  const qs = ['postId=' + encodeURIComponent(postId)];
  if (before) qs.push('before=' + encodeURIComponent(before));
  return request('/api/posts/likers?' + qs.join('&'));
}
// 不让 TA 再关注我：写拉黑关系并清掉已有关注。on=false 撤销。
function blockFollower(targetUserId, on) {
  return request('/api/pet/follow', { method: 'POST', data: { action: 'block', targetUserId: targetUserId, on: on !== false } });
}
// 举报一个人（不是举报某条内容）：复用 post_reports，targetType='pet'。
function reportPetOwner(petId, reason, detail) {
  return request('/api/posts/report', { method: 'POST', data: { targetType: 'pet', petId: petId, reason: reason, detail: detail || '' } });
}

// ── 家人一起养（2d · POST/GET /api/pet/family，POST /api/pet/family-assistant）───────────
//   身份隐式（callContainer 注 x-wx-openid），一律不在 body 传 openid。request.js 非 2xx 抛 Error
//   带 .status/.data/.code；页面据 .data.full（满5人）/.held（被拉黑或冷却·故意不可区分）/.own（你自己的宠物）
//   分支提示，审核挂时后端 503「这会儿发不出去」。
// 申请人自己：发过的申请 + 在哪几只家里（没通过的不带宠物信息）。
function familyMine() {
  return request('/api/pet/family?mine=1');
}
// 某只宠物的家人态：主人视角 {role:'owner',max,members,requests,blocked,invites} /
//   家人视角 {role:'member',me,pet} / 都不是 → 404（不泄露存在）。
function familyForPet(petId) {
  return request('/api/pet/family?petId=' + encodeURIComponent(petId || ''));
}
// 发一条「想一起照顾」申请：扫牌来的带 tagId、邀请链接来的带 invite；label=称呼（预设跳过内容安全）。
function familyRequest(opts) {
  const o = opts || {};
  return request('/api/pet/family', { method: 'POST', data: { op: 'request', tagId: o.tagId || '', invite: o.invite || '', label: o.label || '' } });
}
// 撤回自己发出的、还没被处理的申请。
function familyCancelRequest(requestId) {
  return request('/api/pet/family', { method: 'POST', data: { op: 'cancel', requestId: requestId || '' } });
}
// 家人自己：到期提醒收不收（默认收）。dueReminders 必须是布尔。
function familySetPrefs(petId, dueReminders) {
  return request('/api/pet/family', { method: 'POST', data: { op: 'prefs', petId: petId || '', dueReminders: !!dueReminders } });
}
// 家人自己「不再一起照顾」这只。
function familyLeave(petId) {
  return request('/api/pet/family', { method: 'POST', data: { op: 'leave', petId: petId || '' } });
}
// 主人：发一张邀请链接（7 天，谁拿到都能用来发申请，最多同时开 5 张）。
function familyInvite(petId) {
  return request('/api/pet/family', { method: 'POST', data: { op: 'invite', petId: petId || '' } });
}
// 主人：收回邀请链接（不带 inviteId＝全部收回）。
function familyRevokeInvite(petId, inviteId) {
  const d = { op: 'revoke-invite', petId: petId || '' };
  if (inviteId) d.inviteId = inviteId;
  return request('/api/pet/family', { method: 'POST', data: d });
}
// 主人：同意一条申请，可顺手给个称呼。
function familyApprove(requestId, label) {
  return request('/api/pet/family', { method: 'POST', data: { op: 'approve', requestId: requestId || '', label: label || '' } });
}
// 主人：不同意一条申请；block=true 才拉黑（真乱申请时前端要二次确认）。被拒/被拉黑对申请人说法一样。
function familyReject(requestId, block) {
  return request('/api/pet/family', { method: 'POST', data: { op: 'reject', requestId: requestId || '', block: !!block } });
}
// 主人：移出一位家人；block=true 顺带拉黑。
function familyRemoveMember(memberId, block) {
  return request('/api/pet/family', { method: 'POST', data: { op: 'remove', memberId: memberId || '', block: !!block } });
}
// 主人：改一位家人的称呼（必填，过内容安全）。
function familyRelabel(memberId, label) {
  return request('/api/pet/family', { method: 'POST', data: { op: 'relabel', memberId: memberId || '', label: label || '' } });
}
// 主人：把某个被拉黑的人放开（他之后能再申请）。
function familyUnblock(blockId) {
  return request('/api/pet/family', { method: 'POST', data: { op: 'unblock', blockId: blockId || '' } });
}
// 家人版「问问 TA」小助手（只家人；主人调后端 403，主人走 assistantChat）。AI 调用给足超时。
function familyAssistant(petId, messages) {
  return request('/api/pet/family-assistant', { method: 'POST', data: { petId: petId || '', messages: messages || [] }, timeout: 40000 });
}
// —— 便民派生（纯前端，基于上面两个 GET）——
// 列「我一起养的」宠物（已通过的）：[{petId,label,since}]。
//   🔁 10-14 页面加载提速：走 getCached——首页切换半屏、「我的」、日常都要这一份，60 秒内、之后没写过就不再发。
function myCoRaisedPets() {
  return getCached('/api/pet/family?mine=1').then((r) => (r && r.memberships) || []);
}
// 「一起照顾的」那几只只要名字和头像（「我的」、首页切换半屏）：同一只 60 秒内不再问。
//   🔴 进家人版首页 / 管家人那页照旧用 familyForPet（要最新的身份，被移出了要马上知道）。
function familyForPetCached(petId) {
  return getCached('/api/pet/family?petId=' + encodeURIComponent(petId || ''));
}
// 取我对某只宠物的角色：'owner' | 'member'(家人) | null（都不是时后端 404 → 这里吞成 null）。
function myRoleForPet(petId) {
  return familyForPet(petId).then((r) => (r && r.role) || null).catch(() => null);
}

// _rev: 改动 exports 实体以强制微信开发者工具重新编译本模块（曾出现 getPetQr 旧缓存未刷新 → is not a function）
module.exports = {
  getBreedCare,
  uploadPoopPhoto, signMediaKeys, _rev: 'family-2d-segA', submitFeedback, adminListFeedback, adminFeedbackCount, adminActFeedback, getInbox, getInboxUnread, readInbox, getPostLikers, blockFollower, getConfirmInfo, getOrderLogistics, getAddressConsent, acceptAddressConsent, setOrderAddress, reportPetOwner, request, reportSheetItems, sheetFailToast, getMe, getPublicPet, getPublicPetByNfc, getPetQr, getNfcLink, adminGetNfcLink, collectPet, followPet, getFollows, getCollections, createPet, updatePet, deletePet, genPetBio, assistantChat, assistantMemories, assistantForget, getPetReminders, markPetRemindersRead, getVoiceProfile, saveVoiceProfile, voiceChat, addPetMemory, deletePetMemory, healthOps, getPetTransfers, getPetTransferInvite, createPetTransfer, acceptPetTransfer, cancelPetTransfer, completePetTransfer, requestPetVideo, warmPetVideo, pollPetVideo, refundPetVideo, getNearby, saveNearbyLocation, getNearbySettings, setNearbySettings, createOrder, payOrder, confirmOrder, payOrderBalance, confirmOrderBalance, adminOpenBalance, adminArchiveOrder, confirmDevOrder, getOrders, getOrder, getOrderByNo, refundOrder, cancelOrder, confirmReceiptOrder, deleteOrder, applyAftersale, withdrawAftersale, submitReturnShip, getBoardingToken, createBoardingToken, revokeBoardingToken, getBoardingCard, getBoardingQr, boardingAssistantChat, watchPet, unwatchPet, addCareNote, getCareNotes, getOwnerCareNotes, setCareNoteHidden, getFeed, getPetPosts, getMyPosts, getPostDetail, getComments, addComment, deleteComment, publishPost, deletePost, setPostVisibility, setPostPinned, getPetLogs, getCheckins, checkinOp, makeSkillClips, pollSkillTask, likePost, favPost, getReportReasons, reportPost, uploadPostImage, uploadHomeBg, uploadPetAvatar, getPetImageHistory, adminListPosts, adminActPost, adminListOrders, adminShipOrder, adminRefundOrder, adminApproveAftersale, adminReturnReceived, adminCheckLogistics, adminRejectAftersale, adminSyncRefund, adminShipResync, adminMarkTest, getAdminStats, adminSetInviteQuota, deleteAccount, getOwnerContact, saveOwnerContact, getInviteInfo, acceptInvite, getCircleStatus, createLead, familyMine, familyForPet, familyRequest, familyCancelRequest, familySetPrefs, familyLeave, familyInvite, familyRevokeInvite, familyApprove, familyReject, familyRemoveMember, familyRelabel, familyUnblock, familyAssistant, myCoRaisedPets, myRoleForPet, getCached, familyForPetCached, getInviteInfoCached, getOwnerContactCached, getPetTransfersCached, getMeCached, getCheckinsCached, getAdminFunnel, sendSighting, getSightings, getSightingConsent, acceptSightingConsent, editPost, getCallbackPhone, getCallbackConsent, acceptCallbackConsent, saveCallbackPhone, deleteCallbackPhone, adminListCallbackPhones };
