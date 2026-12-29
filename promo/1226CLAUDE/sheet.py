# 영상 → 시각 표시된 장면 시트. 사용: sheet.py in.mp4 out_prefix 간격초 [시작 끝] [열 행 폭]
import sys,subprocess,io
from PIL import Image,ImageDraw,ImageFont
src,out,step=sys.argv[1],sys.argv[2],float(sys.argv[3])
a,b=(float(sys.argv[4]),float(sys.argv[5])) if len(sys.argv)>5 else (0,None)
cols,rows,w=(map(int,sys.argv[6:9])) if len(sys.argv)>8 else (3,4,640)
if b is None: b=float(subprocess.check_output(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0',src]))
W,H=map(int,subprocess.check_output(['ffprobe','-v','error','-select_streams','v','-show_entries','stream=width,height','-of','csv=p=0',src]).decode().strip().strip(',').split(',')[:2])
h=round(w*H/W/2)*2
raw=subprocess.check_output(['ffmpeg','-v','error','-ss',str(a),'-t',str(b-a),'-i',src,'-vf',f'fps=1/{step}:round=up,scale={w}:{h}','-f','rawvideo','-pix_fmt','rgb24','-'])
n=len(raw)//(w*h*3); f=ImageFont.load_default(20)
for p in range(0,n,cols*rows):
    im=Image.new('RGB',(cols*w,rows*h))
    for i in range(p,min(n,p+cols*rows)):
        t=Image.frombytes('RGB',(w,h),raw[i*w*h*3:(i+1)*w*h*3]); d=ImageDraw.Draw(t)
        d.rectangle((0,0,74,26),fill='red'); d.text((4,2),f'{a+i*step:.1f}',fill='white',font=f)
        im.paste(t,(((i-p)%cols)*w,((i-p)//cols)*h))
    im.save(f'{out}_{p//(cols*rows)}.png'); print(f'{out}_{p//(cols*rows)}.png')
