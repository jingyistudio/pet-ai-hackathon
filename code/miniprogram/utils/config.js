/**
 * 后端接入配置（CLAUDE.md 架构决策：网络层只走 callContainer，收口 request.js）。
 * 回滚开关集中在这里：
 *   USE_CLOUD = true  → 走微信云托管 callContainer（免域名，x-wx-openid 自动注入，生产）
 *   USE_CLOUD = false → 走 HTTP 直连 API_BASE（仅本地/开发者工具联调，验证期回滚用）
 */
module.exports = {
  // 云托管已开通(env=prod / 服务=your-service)：true → callContainer（免域名 + openid 主键，真机/体验版）。
  // 回滚开发预览：改回 false → 走 API_BASE(Vercel HTTP)，并在开发者工具关「校验合法域名」。
  USE_CLOUD: true,
  CLOUD_ENV: 'prod-example',
  CLOUD_SERVICE: 'your-service',
  // 仅 USE_CLOUD=false 的开发回滚入口（非备案域名，不进入大陆用户验证）
  API_BASE: 'https://your-app.example.com',
  // ONBOARDING_UX §4/§6-1 视频开关：已有官方 idle 动态（咪咪 video + 博美/约克夏 gif）→ true，
  // 文案恢复「会动主页」。若某素材缺失会自动按 poster/img 兜底。
  hasVideo: true,
  // 上传照片的「宠物识别」（豆包 vision 校验是否宠物 + 自动物种 + 人格代号）。
  // 关 = 省 token（自测期）；放行所有照片、物种不自动、人格按名字 hash。
  //   （广场上那只长人脸的 ohn）。后台出图前另有一道同样的判断（lib/pet-photo-gate.js），这里是第一道。
  //   ⚠️ 别再为省钱关它：一次识别不到一分钱，关掉的代价是公开主页上出现别人的脸。
  ENABLE_PET_VALIDATE: true,
};
