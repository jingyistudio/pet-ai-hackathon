// 家人视角 / 官方示例房（2026-10-19 · 1.4.1 底栏改成微信原生标签）。
//   和首页同一份页面逻辑（pages/pet/pet-page.js）、同一份界面（pages/pet/pet.wxml），只是换了个非标签的路由：
//   首页现在是标签页，标签页不能 navigateTo；而且「看别人家那只 / 示例那只」不该把主人自己那只顶掉。
//   进来的两种：?role=family&petId=…（家人打开别人家宝贝的主页）、?demo=1（官方示例房）。
//   放在 pkg-social：首页 / 封面页都预下载这个分包，点进来不用等；也不占主包。
Page(Object.assign({}, require('../../pages/pet/pet-page.js')));
