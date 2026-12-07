from PIL import Image,ImageDraw,ImageFont,ImageFilter
from pathlib import Path
import math
O=Path(__file__).resolve().parent;A=O/'assets/真实狗步道摄影概念.png';W,H=1600,900
F='/System/Library/Fonts/STHeiti Medium.ttc';C={'ink':'#273427','olive':'#687958','muted':'#657167','paper':'#F9FAF6','cream':'#FFF9EF','yellow':'#F3DEA0','lav':'#D8D6F5','coral':'#EAB394','road':'#F7F7F2','line':'#D9E1D6','park':'#DDE9D9'}
def font(n):return ImageFont.truetype(F,n)
def text(d,xy,t,n=25,c=None,anchor=None):d.text(xy,t,font=font(n),fill=c or C['ink'],anchor=anchor)
def rr(d,b,r,c,out=None,w=1):d.rounded_rectangle(b,radius=r,fill=c,outline=out,width=w)
def fit(path,size):
 im=Image.open(path).convert('RGB');w,h=im.size;W,H=size;s=max(W/w,H/h);im=im.resize((math.ceil(w*s),math.ceil(h*s)),Image.Resampling.LANCZOS);x=(im.width-W)//2;y=(im.height-H)//2;return im.crop((x,y,x+W,y+H))
def shadow(im,box,r=50,blur=28,alpha=55):
 lay=Image.new('RGBA',im.size,(0,0,0,0));d=ImageDraw.Draw(lay);d.rounded_rectangle(box,radius=r,fill=(35,47,30,alpha));lay=lay.filter(ImageFilter.GaussianBlur(blur));im.paste(lay,(0,0),lay)
def routepts(x,y,sc=1):
 p=[(25,280),(68,255),(93,220),(112,230),(137,198),(170,182),(198,160),(218,126),(242,119),(263,87)]
 return [(int(x+a*sc),int(y+b*sc)) for a,b in p]
def phone(im,x,y,w,h):
 d=ImageDraw.Draw(im);shadow(im,(x+5,y+15,x+w+5,y+h+15),55,30,45)
 rr(d,(x,y,x+w,y+h),50,'#202924');rr(d,(x+9,y+9,x+w-9,y+h-9),42,'#FAFAF6')
 rr(d,(x+w*.36,y+17,x+w*.64,y+35),14,'#202924')
 sx=x+22;sy=y+58;sw=w-44
 text(d,(sx,sy),'今天怎么遛',28,C['ink']);rr(d,(x+w-112,sy+1,x+w-28,sy+31),16,C['lav']);text(d,(x+w-70,sy+16),'模拟',17,C['ink'],anchor='mm')
 rr(d,(sx,sy+48,sx+sw,sy+98),17,C['yellow']);text(d,(sx+17,sy+60),'奶糖  ·  ENFP  ·  想走省力线',17,C['ink'])
 my=sy+113;mh=int(h*.47);rr(d,(sx,my,sx+sw,my+mh),25,'#EEF1E9')
 # schematic non-geographic map
 rr(d,(sx+15,my+20,sx+115,my+125),28,'#D6E8D4');rr(d,(sx+sw-124,my+80,sx+sw-16,my+175),24,'#DCEBDB')
 for dy in (61,140,226):d.line([(sx+8,my+dy),(sx+sw-8,my+dy-28)],fill='#FFFFFF',width=18)
 for dx in (65,159,244):d.line([(sx+dx,my+6),(sx+dx+10,my+mh-5)],fill='#FFFFFF',width=15)
 pts=routepts(sx+8,my+22,sw/318)
 d.line(pts,fill='#FFFFFF',width=17,joint='curve');d.line(pts,fill=C['olive'],width=9,joint='curve')
 for px,py,rad,col in [(pts[0][0],pts[0][1],13,C['coral']),(pts[-1][0],pts[-1][1],13,C['olive'])]:d.ellipse((px-rad,py-rad,px+rad,py+rad),fill=col,outline='white',width=5)
 rr(d,(sx+13,my+12,sx+sw-13,my+50),14,'#FFFFFF');text(d,(sx+26,my+20),'示例路线 · 无真实定位',15,C['muted'])
 by=my+mh+15;rr(d,(sx,by,sx+sw,by+88),20,'#FFFFFF',C['line'],2);text(d,(sx+16,by+11),'平缓短线',22,C['ink']);text(d,(sx+16,by+47),'少走一点  ·  出处可查看',17,C['muted'])
 rr(d,(sx,by+102,sx+sw,by+146),17,C['lav']);text(d,(sx+sw/2,by+124),'查看路线建议',17,C['ink'],anchor='mm')
 return (sx,my,sx+sw,my+mh)
# cover
photo=fit(A,(W,H));im=photo.copy();wash=Image.new('RGBA',(W,H),(0,0,0,0));d=ImageDraw.Draw(wash)
for yy in range(0,340):d.line((0,yy,1050,yy),fill=(250,250,246,int(155*(1-yy/360))))
im=Image.alpha_composite(im.convert('RGBA'),wash).convert('RGB');d=ImageDraw.Draw(im)
rr(d,(64,53,244,103),25,'#FFFFFF');text(d,(154,78),'AI × 数据应用',19,C['olive'],anchor='mm')
text(d,(70,133),'它想多走两圈，',59,C['ink']);text(d,(70,211),'我想走得轻松。',59,C['ink'])
text(d,(70,294),'按狗的性格定制的遛狗地图',28,C['ink'])
phone(im,1136,120,380,680);d=ImageDraw.Draw(im)
rr(d,(74,786,360,834),23,'#FFFFFF');text(d,(217,810),'场景与地图均为示意',18,C['muted'],anchor='mm')
im.save(O/'01-真实狗与地图封面.png',optimize=True)
# product page
im=Image.new('RGB',(W,H),C['paper']);d=ImageDraw.Draw(im)
text(d,(70,48),'今天这只狗，适合走哪条？',54,C['ink']);text(d,(72,126),'拟真遛狗场景＋可读的路线界面',26,C['muted'])
left=fit(A,(720,645));mask=Image.new('L',(720,645),0);ImageDraw.Draw(mask).rounded_rectangle((0,0,719,644),radius=38,fill=255);im.paste(left,(68,202),mask)
d=ImageDraw.Draw(im);rr(d,(68,202,788,847),38,None,C['line'],2)
phone(im,835,167,362,670);d=ImageDraw.Draw(im)
rr(d,(1233,242,1530,397),24,'#FFFFFF',C['line'],2);text(d,(1256,263),'按性格选路',26,C['olive']);text(d,(1256,314),'性格是匹配权重，',19,C['ink']);text(d,(1256,347),'不是诊断结果。',19,C['ink'])
rr(d,(1233,425,1530,601),24,'#FFFFFF',C['line'],2);text(d,(1256,447),'每条建议带出处',25,C['olive']);text(d,(1256,499),'时段、天气与地点',19,C['ink']);text(d,(1256,536),'需按当天数据核对。',19,C['ink'])
rr(d,(1233,630,1530,784),24,'#EFF2EB');text(d,(1256,653),'演示边界',24,C['olive']);text(d,(1256,702),'地图路线为模拟；',18,C['ink']);text(d,(1256,734),'不显示具体小区。',18,C['ink'])
im.save(O/'02-真实狗与路线界面.png',optimize=True)
print(O)
