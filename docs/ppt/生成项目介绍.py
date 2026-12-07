from pathlib import Path
from pptx import Presentation
from pptx.util import Inches,Pt
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import PP_ALIGN
from pptx.oxml.ns import qn
from pptx.oxml.xmlchemy import OxmlElement
ROOT=Path(__file__).resolve().parents[2];A=ROOT/'docs/ppt/assets';OUT=ROOT/'docs/ppt/项目介绍.pptx'
P=Presentation();P.slide_width=Inches(13.333);P.slide_height=Inches(7.5)
COL={k:RGBColor.from_string(v) for k,v in {'olive':'A6AB7C','title':'6D7954','cream':'F6F7F5','brown':'344039','blue':'E9EAF7','white':'FFFFFF','pale':'EEF1E8','gray':'E3E8E4','border':'DCE3DD','muted':'69756F'}.items()};FONT='STHeiti'
def clean(sh):
 st=sh._element.find(qn('p:style'))
 if st is not None:sh._element.remove(st)
 return sh
def shape(s,x,y,w,h,color='cream',round=False,line=None):
 z=s.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE if round else MSO_SHAPE.RECTANGLE,Inches(x),Inches(y),Inches(w),Inches(h));z.fill.solid();z.fill.fore_color.rgb=COL[color]
 if round:
  try:z.adjustments[0]=.12
  except:pass
 if line or color=='white':z.line.color.rgb=COL[line or 'border']
 else:z.line.fill.background()
 if color=='white' and round:
  effects=OxmlElement('a:effectLst');shadow=OxmlElement('a:outerShdw')
  for key,value in {'blurRad':'85000','dist':'18000','dir':'5400000','algn':'ctr','rotWithShape':'0'}.items():shadow.set(key,value)
  rgb=OxmlElement('a:srgbClr');rgb.set('val','9DAEA4');alpha=OxmlElement('a:alpha');alpha.set('val','11000');rgb.append(alpha);shadow.append(rgb);effects.append(shadow);z._element.spPr.append(effects)
 return clean(z)
def oval(s,x,y,w,h,color='olive'):
 z=s.shapes.add_shape(MSO_SHAPE.OVAL,Inches(x),Inches(y),Inches(w),Inches(h));z.fill.solid();z.fill.fore_color.rgb=COL[color];z.line.fill.background();return clean(z)
def t(s,text,x,y,w,h,sz=18,bold=False,color='brown',align=None):
 z=s.shapes.add_textbox(Inches(x),Inches(y),Inches(w),Inches(h));f=z.text_frame;f.word_wrap=True;f.margin_left=f.margin_right=f.margin_top=f.margin_bottom=Pt(0)
 for i,line in enumerate(text.split('\n')):
  p=f.paragraphs[0] if i==0 else f.add_paragraph();p.text=line;p.font.name=FONT;p.font.size=Pt(sz);p.font.bold=bold;p.font.color.rgb=COL[color];p.alignment=align or PP_ALIGN.LEFT
 return z
def line(s,x,y,w,color='olive',h=.018):shape(s,x,y,w,h,color)
def base(n,section,title,source):
 s=P.slides.add_slide(P.slide_layouts[6]);s.background.fill.solid();s.background.fill.fore_color.rgb=COL['cream'];shape(s,0,0,13.333,.045,'olive');t(s,section,.62,.28,6.0,.32,11,True,'title');t(s,f'{n:02d} / 12',11.65,.28,1.05,.32,11,True,'muted',PP_ALIGN.RIGHT);t(s,title,.62,.76,12.05,.82,30,True,'title');line(s,.62,1.69,12.05,'gray',.02);t(s,source,.62,7.04,12.05,.28,10.5,False,'muted');return s
def label(s,head,body,x,y,w,accent='olive'):
 shape(s,x,y,.08,.75,accent);t(s,head,x+.22,y,w-.25,.33,16,True);t(s,body,x+.22,y+.37,w-.25,.48,14.5)
def pill(s,txt,x,y,w,c='blue'):
 shape(s,x,y,w,.4,c,True);t(s,txt,x+.09,y+.08,w-.18,.25,14,True,align=PP_ALIGN.CENTER)
def phone(s,file,x,y,w=2.35):
 h=w*844/390;shape(s,x,y,w,h,'muted',True);inset=.085;innerw=w-2*inset;innerh=innerw*844/390;s.shapes.add_picture(str(A/file),Inches(x+inset),Inches(y+(h-innerh)/2),width=Inches(innerw),height=Inches(innerh));return h
def cropped_image(s,file,x,y,w,h,left=0,right=0,top=0,bottom=0):
 pic=s.shapes.add_picture(str(A/file),Inches(x),Inches(y),width=Inches(w),height=Inches(h));pic.crop_left=left;pic.crop_right=right;pic.crop_top=top;pic.crop_bottom=bottom;return pic
def note(s,src):
 try:s.notes_slide.notes_text_frame.text='Sources\n'+src
 except:pass
# 1 cover
s=P.slides.add_slide(P.slide_layouts[6]);s.background.fill.solid();s.background.fill.fore_color.rgb=COL['cream']
cropped_image(s,'概念图-6-新封面.png',5.72,0,7.61,7.5,left=.19,right=.19)
shape(s,.43,.48,5.7,6.58,'white',True)
shape(s,.78,.83,2.56,.44,'pale',True);t(s,'AI × 数据应用',1.0,.91,2.25,.27,14,True,'title')
t(s,'遛狗路线 Agent',.8,1.58,4.98,.82,38,True,'title')
t(s,'让宠物小号回答\n今天怎么遛',.8,2.64,4.95,1.54,31,True,'brown')
line(s,.82,4.5,4.67,'olive',.028)
t(s,'按狗的性格和精力、主人的体力，\n给出省力又安全的路线和去处。',.82,4.78,4.9,1.1,18,True)
t(s,'三人团队  ·  演示载体：手机网页',.82,6.54,5.0,.36,14,True,'muted');note(s,'封面为概念图，产品页面见后续无头浏览器截图。')
# 2 problem
s=base(2,'问题与用户价值','小区遛狗，一次出门同时遇到时间和安全压力','来源：《预防医学》杭州犬伤门诊研究；用户公开原帖')
t(s,'846,757',.8,2.02,6.14,1.23,52,True);t(s,'例',.85,3.22,.65,.5,26,True);t(s,'杭州 2012–2018 年犬伤门诊接诊量',1.55,3.29,5.54,.47,18)
line(s,.86,4.04,5.92);t(s,'这不是小区事故数；它说明犬伤风险需要可查的提醒。',.86,4.25,5.94,1.05,18)
for i,(h,q) in enumerate([('出户时段','「哪个打工人早上7点前有空出门遛狗」'),('牵绳纠纷','「真的忍不了！小区养狗不牵绳的人到底怎么想」'),('邻里卫生','「小区电梯经常被狗拉屎撒尿该怎么办？」')]):
 y=2.12+i*1.33;shape(s,7.24,y,5.19,1.12,'white',True);pill(s,h,7.43,y+.16,1.44,'pale');t(s,q,7.45,y+.59,4.75,.42,14.5)
shape(s,.78,5.82,11.65,.75,'olive',True);t(s,'需求：按今天的条件决定何时出门、走哪条路、路上留意什么。',1.04,6.01,11.1,.39,18,True)
note(s,'https://www.zjyfyxzz.com/CN/abstract/abstract1522.shtml\n小红书公开原帖见团队小区遛狗痛点调研；原话日期及链接保存在调研表。')
# 3 closed loop
s=base(3,'产品方案','宠物小号把出门前、路上和遛后连成一次体验','来源：团队产品方案；社交事件在演示中使用模拟数据')
steps=[('01','出门前','问今天怎么遛','档案、性格与精力\n主人想走多远'),('02','路上','模拟事件卡','同路缘分与避雷预警\n犬伤门诊信息提示'),('03','遛后','战报与图鉴','回看事件与路线反馈\n保留趣味性格收集')]
for i,(no,h,sub,body) in enumerate(steps):
 x=.76+i*4.22;shape(s,x,2.25,3.83,3.46,'white',True);oval(s,x+.24,2.52,.66,.66,'blue' if i==1 else 'olive');t(s,no,x+.39,2.69,.4,.31,17,True);t(s,h,x+.24,3.42,3.35,.5,24,True);t(s,sub,x+.24,4.05,3.35,.44,18,True);t(s,body,x+.24,4.67,3.31,.83,15)
 if i<2:t(s,'→',x+3.88,3.45,.3,.55,25,True)
shape(s,.78,6.07,11.72,.57,'blue',True);t(s,'关键：每次建议标明来源；演示中的社交事件明确写“模拟”。',1.02,6.18,11.14,.36,16,True)
# 4 create pet screenshots
s=base(4,'产品演示 01','建宠物小号已有原型，视觉升级聚焦性格卡','来源：左侧为 390×844 当前原型实拍；右侧为概念效果图')
t(s,'当前原型实拍',.81,1.82,2.1,.32,14,True,'muted',PP_ALIGN.CENTER)
phone(s,'建小号-手机截图.png',.79,2.18,2.08)
cropped_image(s,'界面概念-建档性格.jpg',3.05,2.0,9.55,4.79,top=.05,bottom=.05)
pill(s,'概念效果图',3.4,2.27,1.85,'pale')
t(s,'一张卡看懂它',3.4,2.96,3.43,.52,23,True,'title')
label(s,'档案输入','体型、年龄段与精力。',3.42,3.82,3.11)
label(s,'性格生成','复用已有 7 题测试。',3.42,4.82,3.11,'blue')
t(s,'新增场景题用于估算社交电量与避雷标签。',3.43,6.08,3.24,.57,14.5,True)
# 5 chat demo honest
s=base(5,'产品演示 02','“今天怎么遛”把聊天输入和路线预览放在一起','来源：左侧为当前性格卡实拍；右侧为问答与路线概念效果图')
t(s,'当前原型实拍',.81,1.82,2.1,.32,14,True,'muted',PP_ALIGN.CENTER)
phone(s,'性格卡-手机截图.png',.79,2.18,2.08)
cropped_image(s,'界面概念-路线问答.jpg',3.05,2.0,9.55,4.79,top=.05,bottom=.05)
pill(s,'界面示意',3.4,2.27,1.63,'pale')
t(s,'主人：想走短一点',3.4,3.04,4.15,.53,21,True,'title')
t(s,'宠物小号先核对精力、天气与路线条件，\n再给省力路线的建议和出处。',3.4,3.72,4.15,1.02,16,True)
shape(s,3.38,5.28,3.62,.93,'white',True)
t(s,'载体：演示为手机网页\n上线先做微信小程序',3.62,5.42,3.14,.68,15,True)
# 6 events/report
s=base(6,'产品演示 03','遛后战报串起模拟事件、路线反馈与性格图鉴','来源：左侧为当前战报实拍；右侧为事件与图鉴概念效果图')
t(s,'当前原型实拍',.81,1.82,2.1,.32,14,True,'muted',PP_ALIGN.CENTER)
phone(s,'战报-手机截图.png',.79,2.18,2.08)
cropped_image(s,'界面概念-战报事件.jpg',3.05,2.0,9.55,4.16,top=.1,bottom=.1)
pill(s,'概念效果图',3.42,2.27,1.85,'pale')
for x,head,body in [(6.32,'同路缘分','模拟'),(8.45,'避雷预警','模拟'),(10.57,'机构信息','示意')]:
 shape(s,x,6.23,1.92,.59,'white',True);t(s,head,x+.06,6.28,1.8,.27,14,True,'title',PP_ALIGN.CENTER);t(s,body,x+.06,6.54,1.8,.23,14,False,'muted',PP_ALIGN.CENTER)
# 7 data and agent
s=base(7,'AI 与数据','公共数据、宠物档案和 Agent 应形成可回查的回答','来源：杭州市卫健委开放目录；良渚遗址公园目录；高德天气接口')
for i,(h,b) in enumerate([('犬伤门诊','开放目录 71 条'),('园区客流','2023 年历史统计'),('天气与场所','高德 API 与 POI 接入方案')]):
 y=2.12+i*1.05;shape(s,.77,y,3.4,.88,'white',True);t(s,h,.97,y+.1,2.9,.32,17,True);t(s,b,.97,y+.47,3.03,.34,14)
t(s,'→',4.34,3.15,.47,.55,25,True);shape(s,4.89,2.76,2.05,1.3,'olive',True);t(s,'Agent',5.1,3.22,1.61,.43,22,True,align=PP_ALIGN.CENTER);t(s,'→',7.05,3.15,.47,.55,25,True)
shape(s,7.64,2.09,4.77,3.75,'white',True);pill(s,'界面示意',7.92,2.34,1.55,'blue');t(s,'宠物小号回答',7.92,2.93,4.16,.39,19,True);t(s,'汪！先选一条省力的短路线。\n出门前再核对天气与路线条件。',7.92,3.51,4.13,1.08,17)
shape(s,7.91,4.86,4.18,.62,'blue',True);t(s,'出处栏：机构名录 / 天气 / 历史客流',8.08,5.01,3.91,.36,14,True)
shape(s,.77,6.09,11.62,.56,'pale',True);t(s,'当前可展示的是数据来源和界面示意；真实调用结果需由现场联调验证。',1.02,6.21,11.16,.32,15,True)
# 8 comparison
s=base(8,'创新与体验','三类模拟事件把“主动找”变成路上的适时提示','来源：同类产品公开介绍；犬行为研究与团队方案')
for i,(h,b) in enumerate([('同路缘分','路线重合后，才提示申请成为好友'),('避雷预警','性格与相遇场景触发绕行建议'),('气味留言','用狗的口吻留下一句路上心情')]):
 x=.74+i*4.19;shape(s,x,2.04,3.83,1.14,'white',True);t(s,h,x+.18,2.23,3.45,.38,18,True);t(s,b,x+.18,2.68,3.45,.36,14)
shape(s,.77,3.58,11.64,2.52,'white',True)
headers=['类型','用户主要动作','本方案差异'];cols=[.99,4.26,8.58]
for x,h in zip(cols,headers):t(s,h,x,3.82,3.4,.35,16,True)
line(s,.99,4.3,10.95)
for j,row in enumerate([['路线类','主动查路线','缺少狗的性格输入'],['附近狗友类','主动找狗友','需要用户密度'],['本方案','先问今天怎么遛','按条件提示模拟事件']]):
 y=4.48+j*.5
 for x,v in zip(cols,row):t(s,v,x,y,3.4,.39,14.5,j==2)
line(s,.99,6.17,10.95)
t(s,'演示中的同路、避雷与留言均为模拟；自动触发效果仍属设计方案。',.87,6.42,11.35,.35,15,True)
# 9 near/far
s=base(9,'近交 + 远交','按当天条件配路线，让小区日常走向周末远行','来源：团队路线规则与概念图；性格搭配和路线名称均为模拟示意')
t(s,'近交  /  今天怎么遛',1.27,1.91,4.34,.36,16,True,'title')
t(s,'远交  /  周末去哪里',8.45,1.91,4.21,.36,16,True,'title')
cropped_image(s,'概念图-5-性格配路线.png',1.28,2.31,10.77,3.91,top=.15,bottom=.15)
for x,kind,route in [
 (1.58,'ENFP 社交小太阳','草坪交流线 · 模拟'),
 (4.13,'ESTP 拆家冒险家','开阔探索线 · 模拟'),
 (6.69,'INFJ 温柔守护者','安静嗅闻线 · 模拟'),
 (9.24,'ISFJ 暖心管家','平路短慢线 · 模拟')]:
 shape(s,x,6.2,2.43,.62,'white',True);t(s,kind,x+.08,6.29,2.27,.23,14,True,'title',PP_ALIGN.CENTER);t(s,route,x+.08,6.52,2.27,.24,14,False,'muted',PP_ALIGN.CENTER)
note(s,'概念图 5 只展示视觉方向。MBTI 是次要参考；实际路线建议还依赖避雷标签、估算社交电量、天气及当地规定。')
# 10 business
s=base(10,'商业模式','商家自助补数据与广告展示，是计划中的变现链条','来源：团队商业设想；尚无商家合作')
steps=[('01','商家自助补数据','店名、宠物限制、费用与来源'),('02','付费曝光标广告','人工核对公开说明，付费位标广告'),('03','用户发现去处','路线与远行卡片展示'),('04','后续交易','真实预订与分成仍需验证')]
for i,(n,h,b) in enumerate(steps):
 x=.68+i*3.15;shape(s,x,2.18,2.83,2.69,'white',True);pill(s,n,x+.18,2.4,.52,'olive' if i%2==0 else 'blue');t(s,h,x+.18,3.04,2.46,.63,18,True);t(s,b,x+.18,3.83,2.44,.83,14)
 if i<3:t(s,'→',x+2.88,3.19,.32,.47,22,True)
shape(s,.75,5.36,11.83,1.18,'pale',True);t(s,'这版不做',1.0,5.56,1.56,.4,18,True);t(s,'真实预订  /  全量商家库  /  排行榜  /  社交私信',2.73,5.56,9.24,.68,17)
# 11 compliance + share screenshot
s=base(11,'安全与合规','三道位置红线写进产品，分享前先让用户看清内容','来源：《个人信息保护法》第28、29条；当前分享原型与概念效果图')
cropped_image(s,'界面概念-分享预览.jpg',5.13,2.07,7.33,4.43)
for i,(h,b) in enumerate([('默认关闭','位置能力单独同意后才开启'),('模糊展示','好友可见，只显示到小区级，延后显示'),('分享裁剪','起终点各裁约 200 米，不露小区名')]):label(s,h,b,.78,2.05+i*1.08,4.45,'blue' if i==2 else 'olive')
shape(s,.78,5.49,4.43,.88,'pale',True);t(s,'限养区只提醒、不锁定；\n具体街道以政府最新公告为准。',.98,5.62,4.04,.67,14.5,True)
phone(s,'分享路线卡-手机截图.png',5.34,2.72,1.63)
pill(s,'当前原型实拍',5.38,2.27,2.18,'white')
pill(s,'概念效果图',9.72,6.14,1.85,'white')
note(s,'https://www.cac.gov.cn/2021-08/20/c_1631050028355286.htm\n分享路线卡为当前原型的真实截图，交互和数据均标模拟；概念图不代表已上线功能。')
# 12 team/next
s=base(12,'团队与下一步','三人团队先把网页演示跑通，再把路线能力放进小程序','来源：团队分工与会议结论；现阶段演示载体为手机网页')
shape(s,.76,2.02,6.73,1.05,'white',True);t(s,'Hope',1.0,2.22,1.14,.37,17,True);t(s,'公共数据、Agent 与接口',2.24,2.22,4.81,.38,16)
shape(s,.76,3.18,6.73,1.05,'white',True);t(s,'Paul',1.0,3.38,1.14,.37,17,True);t(s,'手机原型、视觉与演示分镜',2.24,3.38,4.83,.38,16)
shape(s,.76,4.34,6.73,1.05,'white',True);t(s,'jingyi',1.0,4.54,1.14,.37,17,True);t(s,'产品、PPT、合规与商业',2.24,4.54,4.83,.38,16)
shape(s,7.75,2.02,4.74,3.37,'white',True);t(s,'前作如实说明',8.03,2.29,4.15,.42,20,True);t(s,'复用：宠物档案、7 题性格测试、\n部分后端。\n\n本次新做：路线、事件和 Agent。',8.03,2.93,4.1,1.92,16)
shape(s,.76,5.76,11.73,.89,'olive',True);t(s,'下一步：接入真实数据与 Agent；演示网页先跑通；上线先做微信小程序。',1.02,5.99,11.15,.4,17,True)
t(s,'现场打开手机网页演示。',.84,6.77,11.55,.28,11.5)
note(s,'团队此前做过宠物档案小程序；本次新做范围单列。二维码需有效公开演示网址后再生成。')
P.save(OUT);print(OUT,len(P.slides))
