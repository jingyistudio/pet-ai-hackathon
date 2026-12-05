// DESIGN_TOKENS · JS 常量版（用于 JS 里需要颜色/资源前缀的场景）
// 与 styles/tokens.wxss 保持一致，源自 moodmold.html :root。
module.exports = {
  color: {
    primary: '#9B86D9',
    primary2: '#C99AD8',
    primaryDark: '#6B5BBE',
    pink: '#e8547a',
    green: '#3DC87A',
    purple: '#7B6EF6',
    ink: '#4A3D7A',
    inkSoft: '#8A7DB8',
    tagPink: '#E8A0C4',
    tagMint: '#7FD4A8',
    mist: ['#EDE9FB', '#E6DEF7', '#DCD2F2'],
  },
  // 验证期：静态图全部本地打包（大陆 Vercel 不可达）。
  // Phase 4 云托管对象存储就绪后，改回 'https://<cos-domain>/assets' 即可全量切换。
  ASSET_BASE: '/assets',
};
