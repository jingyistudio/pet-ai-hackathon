from PIL import Image, ImageDraw, ImageFont, ImageFilter
from pathlib import Path
import math
O=Path(__file__).resolve().parent
SRC=O/'assets/奔跑小狗摄影感底图.png'
W,H=1600,900
FONT='/System/Library/Fonts/STHeiti Medium.ttc'
C={'ink':'#26352B','olive':'#637653','muted':'#718071','cream':'#FFF9EF','yellow':'#F8DC91','apricot':'#ED996B','blue':'#B6DBEB','lav':'#DAD5FA','park':'#D7E8D1','map':'#F0F3EB','road':'#FFFFFF','line':'#DCE3D7'}
def f(n):return ImageFont.truetype(FONT,n)
def tx(d,x,y,t,n=24,c='ink',anchor=None):d.text((x,y),t,font=f(n),fill=C.get(c,c),anchor=anchor)
def rr(d,b,r,fill,outline=None,width=1):d.rounded_rectangle(b,radius=r,fill=C.get(fill,fill),outline=C.get(outline,outline),width=width)
def fit(im,sz):
 w,h=im.size;W,H=sz;s=max(W/w,H/h);im=im.resize((math.ceil(w*s),math.ceil(h*s)),Image.Resampling.LANCZOS);x=(im.width-W)//2;y=(im.height-H)//2;return im.crop((x,y,x+W,y+H))
def shadow(canvas,mask,x,y,blur=24,alpha=58):
 m=Image.new('RGBA',canvas.size);m.paste((31,45,34,alpha),(x,y,x+mask.width,y+mask.height),mask.getchannel('A'));m=m.filter(ImageFilter.GaussianBlur(blur));canvas.alpha_composite(m)
def curve(d,pts,col,width):
 out=[]
 for i in range(0,len(pts)-3,3):
  a,b,c,e=pts[i:i+4]
  for j in range(61):
   t=j/60;u=1-t
   out.append((int(u**3*a[0]+3*u*u*t*b[0]+3*u*t*t*c[0]+t**3*e[0]),int(u**3*a[1]+3*u*u*t*b[1]+3*u*t*t*c[1]+t**3*e[1])))
 d.line(out,fill=col,width=width,joint='curve')
 return out
def phone(photo):
 w,h=430,735
 p=Image.new('RGBA',(w,h),(0,0,0,0));d=ImageDraw.Draw(p)
 rr(d,(5,5,w-5,h-5),55,'#243027');rr(d,(14,14,w-14,h-14),47,'#FAFBF7')
 rr(d,(w//2-55,22,w//2+55,42),20,'#263029')
 tx(d,36,70,'今天怎么遛',30);rr(d,(326,71,392,104),16,'lav');tx(d,359,88,'模拟',16,anchor='mm')
 # personality header with a real dog avatar from the generated scene
 rr(d,(30,121,400,235),26,'yellow')
 av=photo.crop((365,328,665,610)).resize((82,82),Image.Resampling.LANCZOS)
 mask=Image.new('L',(82,82));ImageDraw.Draw(mask).ellipse((0,0,81,81),fill=255)
 p.paste(av,(46,137),mask);d=ImageDraw.Draw(p);d.ellipse((46,137,128,219),outline='#FFFFFF',width=4)
 tx(d,145,139,'奶糖  ·  ENFP',23);tx(d,145,172,'活力探索家',18,'olive');tx(d,145,199,'想探索，也想轻松走',15,'ink')
 tx(d,36,255,'今天的路线建议',21)
 rr(d,(30,295,400,580),27,'map')
 # generic schematic map, deliberately no real place labels or coordinates
 for b in [(43,318,117,385),(302,327,383,400),(64,478,137,557),(287,479,375,555)]:rr(d,b,25,'park')
 for y in (352,425,513):d.line([(36,y),(392,y-26)],fill=C['road'],width=17)
 for x in (100,192,284,355):d.line([(x,305),(x+12,572)],fill=C['road'],width=14)
 pts=curve(d,[(75,526),(123,500),(130,445),(181,450),(225,466),(255,366),(338,353)],'#FFFFFF',17)
 d.line(pts,fill=C['apricot'],width=9,joint='curve')
 for px,py,col in [(pts[0][0],pts[0][1],'apricot'),(pts[-1][0],pts[-1][1],'olive')]:d.ellipse((px-11,py-11,px+11,py+11),fill=C[col],outline='#FFFFFF',width=4)
 rr(d,(46,310,252,343),15,'#FFFFFF');tx(d,60,316,'示例路线 · 无真实定位',15,'muted')
 rr(d,(30,593,400,666),21,'#FFFFFF','line',2);tx(d,47,603,'平缓短线',21);tx(d,47,637,'性格匹配 · 条件筛选 · 出处可查看',15,'muted')
 rr(d,(30,679,400,721),18,'lav');tx(d,215,701,'看看它的理由',18,anchor='mm')
 return p.rotate(-4,Image.Resampling.BICUBIC,expand=True)
photo=fit(Image.open(SRC).convert('RGB'),(W,H))
im=photo.convert('RGBA')
# Light veil in headline zone; subtle violet glow anchors the product.
veil=Image.new('RGBA',(W,H));vd=ImageDraw.Draw(veil)
for y in range(0,410):
 a=int(172*(1-y/425));vd.line((0,y,890,y),fill=(255,253,247,a))
im=Image.alpha_composite(im,veil)
glow=Image.new('RGBA',(W,H));gd=ImageDraw.Draw(glow);gd.ellipse((940,90,1690,990),fill=(201,195,250,123));glow=glow.filter(ImageFilter.GaussianBlur(90));im=Image.alpha_composite(im,glow)
d=ImageDraw.Draw(im)
# Orange route graphic sits on the open path, clear of the dog's face.
pts=curve(d,[(655,865),(760,850),(767,720),(895,730),(988,736),(990,611),(1108,617)],'#FFF8EC',22)
d.line(pts,fill=C['apricot'],width=12,joint='curve')
d.ellipse((641,850,669,878),fill=C['apricot'],outline='#FFFFFF',width=5)
# Headline
rr(d,(68,55,290,99),22,'#FFFFFF');tx(d,179,77,'AI × 数据应用',19,'olive',anchor='mm')
tx(d,69,129,'今天怎么遛？',65);tx(d,69,211,'先问这只狗。',65)
tx(d,74,306,'按性格与当下状态，给出有出处的路线建议。',24,'ink')
# Small compass/star details
for cx,cy,s,col in [(997,105,12,'#FFE59C'),(1510,138,10,'#EFC09A'),(1010,490,8,'#FFFFFF')]:
 d.polygon([(cx,cy-s),(cx+s*.26,cy-s*.26),(cx+s,cy),(cx+s*.26,cy+s*.26),(cx,cy+s),(cx-s*.26,cy+s*.26),(cx-s,cy),(cx-s*.26,cy-s*.26)],fill=col)
# Phone
p=phone(photo);px,py=1112,104
shadow(im,p,px+18,py+25,30,65);im.alpha_composite(p,(px,py))
# Floating personality card and reason card, with independent shadows.
def card(x,y,w,h,angle,fill,render):
 a=Image.new('RGBA',(w,h),(0,0,0,0));dd=ImageDraw.Draw(a);rr(dd,(4,4,w-4,h-4),25,fill);render(dd);a=a.rotate(angle,Image.Resampling.BICUBIC,expand=True);shadow(im,a,x+7,y+13,23,55);im.alpha_composite(a,(x,y))
def personality(dd):
 rr(dd,(20,20,92,50),14,'#FFFFFF');tx(dd,56,35,'PET MBTI',14,'olive',anchor='mm')
 tx(dd,21,67,'奶糖的性格',24);tx(dd,21,104,'ENFP · 活力探索家',20,'ink')
card(830,128,310,151,5,'yellow',personality)
def reason(dd):
 tx(dd,23,19,'为什么建议这条路？',21)
 rr(dd,(23,58,112,88),15,'blue');tx(dd,67,73,'性格匹配',15,anchor='mm')
 rr(dd,(120,58,209,88),15,'lav');tx(dd,164,73,'条件筛选',15,anchor='mm')
 tx(dd,23,102,'依据可查看 · 条件需核对',16,'muted')
card(856,640,293,140,-6,'#FFFFFF',reason)
# Footer disclaimer
rr(ImageDraw.Draw(im),(68,805,485,848),22,'#FFFFFF');tx(ImageDraw.Draw(im),89,815,'摄影感场景 / 地图与路线均为模拟示意',17,'muted')
im.convert('RGB').save(O/'01-浮动卡片真实狗封面.png',optimize=True)
print(O/'01-浮动卡片真实狗封面.png')
