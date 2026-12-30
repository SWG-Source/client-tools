// Scene coordinates are in the 1672 x 941 illustration, including offscreen
// flight paths. All phases use elapsed visible seconds, independent of FPS.
const { sin, cos, PI } = Math;
const width = 1672, height = 941;
const cycle = n => n - Math.floor(n);
const noise = i => cycle(sin(i * 71.317 + 19) * 17431.931);
const gold = '#ffce79', fire = '#ff7836', frost = '#9defff', jade = '#89ffbe';

function glow(c,x,y,rx,ry,color,alpha) {
  c.save();
  c.translate(x,y);
  c.scale(rx,ry);
  c.globalAlpha = alpha;
  const g = c.createRadialGradient(0,0,0,0,0,1);
  g.addColorStop(0,color);
  g.addColorStop(.36,color+'70');
  g.addColorStop(1,color+'00');
  c.fillStyle = g;
  c.fillRect(-1,-1,2,2);
  c.restore();
}

function line(c,x,y,dx,dy,color,alpha,size) {
  c.globalAlpha = alpha;
  c.strokeStyle = color;
  c.lineWidth = size;
  c.beginPath();
  c.moveTo(x,y);
  c.lineTo(x+dx,y+dy);
  c.stroke();
}

function beacon(x,y,size,color,rate=2,phase=0) {
  return (c,t) => {
    const pulse = (.5+.5*sin(rate*t+phase))**3;
    glow(c,x,y,size,size,color,.47*pulse);
    glow(c,x,y,size*1.6,size*.1,color,.34*pulse);
  };
}

// Follow a curved wind field. Vary the period and depth of every particle,
// dissolving it before the next emission so even long previews loop cleanly.
function drift(x,y,w,h,dx,dy,seconds,n,color,r,kind='dust') {
  return (c,t) => {
    for (let i=0; i<n; i++) {
      const depth = .45+.55*noise(i);
      const u = cycle(t*depth/seconds+noise(i+120));
      const a = sin(PI*u);
      const phase = i*7.1+t*depth;
      const size = r*depth;
      const px = x+w*noise(i+202)+(u-.5)*dx+size*4*sin(phase)*a;
      const py = y+h*noise(i+431)+(u-.5)*dy+size*2*cos(phase*.74)*a;
      if (kind==='rain') {
        line(c,px,py,-2,15*depth,color,.24*a*depth,size);
      } else if (kind==='leaf') {
        c.fillStyle = color;
        c.globalAlpha = a*.8;
        c.beginPath();
        c.ellipse(px,py,size,size*(.15+.32*Math.abs(sin(phase))),phase*.83,0,2*PI);
        c.fill();
      } else if (kind==='bubble') {
        c.strokeStyle = color;
        c.globalAlpha = a*.54;
        c.lineWidth = .9;
        c.beginPath();
        c.arc(px,py,size,PI*.92,PI*1.93);
        c.stroke();
        glow(c,px-size*.5,py-size*.7,1.6,1.6,'#ffffff',a*.93);
      } else {
        const intensity = a*depth*(.64+.34*cos(phase*2.2));
        if (kind==='spark') glow(c,px,py,size*5,size*5,color,intensity*.46);
        glow(c,px,py,size,size,color,intensity);
      }
    }
  };
}

// Cache small, irregular clouds instead of painting hundreds of gradient
// circles per frame. Only the colors in the active scene are requested.
const clouds = new Map();
function puff(c,x,y,w,h,tint,opacity,rotation=0) {
  let stamp=clouds.get(tint);
  if(!stamp) {
    stamp=document.createElement('canvas');
    stamp.width=stamp.height=144;
    const brush=stamp.getContext('2d');
    for(let i=0;i<64;i++) {
      const a=2*PI*noise(i), r=48*Math.sqrt(noise(i+120));
      const size=10+27*noise(i+22);
      glow(brush,72+.84*r*cos(a),72+.84*r*sin(a),size,size,tint,.45*(1-r/74));
    }
    clouds.set(tint,stamp);
  }
  c.save();
  c.translate(x,y);
  c.rotate(rotation);
  c.globalAlpha=opacity;
  c.drawImage(stamp,-w,-h,2*w,2*h);
  c.restore();
}

function mist(x,y,amount,color,seconds=22,dx=220,dy=-28,strength=.14) {
  return (c,t) => {
    for (let i=0; i<10; i++) {
      const u=cycle(t/seconds+i/10), span=.58+noise(i);
      puff(c,x+dx*(u-.5)+amount*(noise(i+7)-.5),y+dy*(u-.5)+19*sin(i*8+u*5),
        amount*.36*span,49*span,color,strength*sin(PI*u),.09*sin(u*6+i));
    }
  };
}

function plume(x,y,dx,rise,seconds,color,strength=.31) {
  return (c,t) => {
    for (let i=0;i<16;i++) {
      const u=cycle(t/seconds+i/16);
      const size=rise*(.10+.31*u)*(.72+.51*noise(i));
      const px=x+dx*u**1.17+size*.42*sin(i*1.9+u*7);
      puff(c,px,y-rise*u,size,size*1.13,color,strength*sin(PI*u)**.7*(1-.58*u),i+u*3);
    }
  };
}

// Intersecting ripples break up a reflection. The highlights travel with
// the crests and broaden as the surface approaches the camera.
function water(x,y,w,h,color='#fff4cf',speed=1) {
  return (c,t) => {
    for(let i=0;i<78;i++) {
      const v=noise(i+6), a=noise(i+161), phase=t*speed*(.75+.38*v);
      const crest=sin(20*a+12*v-phase*2.1)+.66*cos(11*a-27*v+phase*2.8);
      const px=x+w*a+6*sin(phase+i), py=y+v*h+1.6*cos(phase*2+i);
      const len=(.28+.72*v)*(6+21*noise(i+101));
      const light=Math.abs(crest)/1.66;
      line(c,px-len/2,py,len,.65*sin(i+phase),crest>0?color:'#161d33',.44*light**2,1+v);
      if(crest>1)line(c,px,py+2,len*.43,0,color,(crest-1)*.72,1.1);
    }
  };
}

function ripple(x,y,size,seconds) {
  return (c,t) => {
    for (let i=0; i<3; i++) {
      const u = cycle(t/seconds+i/3);
      c.strokeStyle = '#fff6cf';
      c.globalAlpha = sin(PI*u)*(1-u)*.76;
      c.lineWidth = 1.3;
      c.beginPath();
      c.ellipse(x,y,4+u*size,1+.135*u*size,0,0,2*PI);
      c.stroke();
    }
  };
}

// Water accelerates after it clears the ledge. Molten rock falls more
// slowly, broadens into thick ribbons and lights the plunge pool.
function falls(x,y,w,h,color='#e5fbff',dx=0) {
  const lava=color===gold;
  return (c,t) => {
    const count=Math.min(75,Math.round(16+w*.62));
    for(let i=0;i<count;i++) {
      const u=cycle(t/((lava?3.4:1.55)+noise(i)*1.13)+noise(i+100));
      const p=u*(.28+.72*u), spread=noise(i+300)-.5;
      const px=x+spread*w*(1+p*.15)+dx*u+sin(9*u+i)*1.3;
      const len=Math.min(h*(1-p),h*(.028+.17*u));
      line(c,px,y+p*h,dx*len/(h*(.28+1.44*u)),len,color,
        (.28+.39*noise(i+58))*sin(PI*u),1+noise(i)*(lava?5:3.1));
    }
    const end=x+dx;
    glow(c,end,y+h,w*1.6,27,color,.22+.11*sin(t*2.3));
    for(let i=0;i<6;i++) {
      const u=cycle(i/6+t/3.4);
      puff(c,end+(noise(i)-.5)*w*1.6+7*u,y+h-h*.16*u,22+w*.43,10+u*28,
        lava?'#ff9541':'#f5ffff',.24*sin(PI*u),.2*sin(i+4*u));
    }
  };
}

function weld(x,y,scale=1) {
  return (c,t) => {
    const pulse=.64+.16*sin(11*t)+.17*cos(23*t);
    c.save();
    c.translate(x,y);
    c.scale(scale,scale);
    c.globalCompositeOperation='lighter';
    glow(c,0,0,115,113,'#77afff',pulse*.72);
    glow(c,0,0,180,8,'#c9f2ff',pulse*.72);
    for(let i=0;i<44;i++) {
      const u=cycle(noise(i+240)+t/(.57+.61*noise(i+82)));
      const vx=369*(noise(i+1)-.5), vy=-174*noise(i+8);
      const px=vx*u, py=vy*u+203*u*u;
      const color=i%3?'#ff9f44':'#cbfaff';
      glow(c,px,py,7,6,color,(1-u)*.83);
      line(c,px,py,vx*.052,(vy+406*u)*.052,color,(1-u)*.98,2.1);
    }
    c.restore();
  };
}

function birds(x,y,span) {
  return (c,t) => {
    for(let i=0;i<6;i++) {
      const u=cycle(t/35+.18+i*.018);
      const px=x+span*u, py=y+noise(i)*35+12*sin(i+u*7)-31*u;
      const wing=sin(8*t+i*8)*3.6*Math.max(.1,sin(t*1.3+i))-.7;
      const a=sin(PI*u)*.78;
      for(const sign of [-1,1]) {
        line(c,px,py,sign*2.9,wing-1.2,'#221e26',a,1.5);
        line(c,px+sign*2.9,py+wing-1.2,sign*2.1,wing*.3+.6,'#221e26',a,.9);
      }
    }
  };
}

// Blades are rooted individually. Wind reaches the tips after the stems,
// with the same gust travelling across adjacent clumps.
function grass(x,y,w,h,shade='#905678',light='#ffcf91') {
  return (c,t) => {
    for(let i=0;i<Math.min(360,w*.76);i++) {
      const px=x+w*noise(i+731), py=y-h*noise(i+842)*.38;
      const len=h*(.25+.71*noise(i+421));
      const phase=px*.016-t*1.82;
      const bend=len*(.27+.21*sin(phase)+.11*sin(.037*px-3*t)+noise(i)*.38);
      const tipX=px+bend, tipY=py-len+bend*.27;
      c.beginPath();
      c.moveTo(px,py);
      c.quadraticCurveTo(px+.17*bend,py-.56*len,tipX,tipY);
      c.quadraticCurveTo(px+.17*bend+len*.055,py-.56*len,px,py);
      c.globalAlpha=.26+.33*noise(i+8);
      c.fillStyle=i%4?shade:light;
      c.fill();
      if(i%4===0)line(c,tipX,tipY,.14*bend,-len*.07,light,.58,1.6);
    }
  };
}

// Moving folds on a tethered pennant. The free edge is split into two
// tapered tongues, with the light and shadow following each curved fold.
function flag(x,y,w,h,drop) {
  return (c,t) => {
    c.save();
    c.translate(x,y);
    const n=60;
    const edge=(u,v)=>{
      const wave=sin(9*u-3.9*t+v*.9)+.37*sin(17*u-5.4*t+v);
      return [w*u*(1.03+.018*wave),drop*u+h*(v*(1-u*.26)+u*.18*wave)];
    };
    for(let i=0;i<n;i++) {
      const u=i/n, next=(i+1.14)/n;
      for(let j=0;j<2;j++) {
        const slit=.32*Math.max(0,(u-.52)/.48);
        const a=j?.5+slit:0, b=j?1:.5-slit;
        const light=cos(9*u-3.9*t+.5*j);
        c.fillStyle='rgb('+Math.round(136+light*36)+','+Math.round(48+light*17)+','+Math.round(20+light*7)+')';
        c.globalAlpha=.72+.14*light;
        c.beginPath();
        c.moveTo(...edge(u,a));
        c.lineTo(...edge(next,a));c.lineTo(...edge(next,b));c.lineTo(...edge(u,b));c.fill();
      }
    }
    c.restore();
  };
}

function flame(x,y,h) {
  return (c,t) => {
    const wind=sin(5*t+x)+.43*sin(12*t);
    glow(c,x,y-h*.42,h*1.8,h*1.6,'#ff7920',.43+.15*wind+.09*cos(19*t));
    for(let i=0;i<7;i++) {
      const u=cycle(i/7+t*(1.1+.47*noise(i)));
      const px=x+h*((noise(i+15)-.5)*.42*(1-u)+u*u*.18*wind);
      glow(c,px,y-h*u,h*(.29-.19*u),h*.35,i%2?gold:'#ff6322',.82*(1-u));
    }
    glow(c,x,y-h*.18,h*.26,h*.38,'#fff3b5',.71+.22*sin(14*t));
  };
}

function eruption(x,y,size,dx) {
  const smoke=plume(x,y,dx,size*1.9,22,'#473437',.47);
  return (c,t) => {
    smoke(c,t);
    const pulse=.61+.24*sin(2*t)+.14*cos(5*t);
    glow(c,x,y,size*.68,size*.39,fire,pulse);
    for(let i=0;i<24;i++) {
      const u=cycle(t/(2.3+noise(i))+noise(i+73));
      const vx=size*(noise(i+11)-.5)*.84;
      const vy=size*(.24+.58*noise(i+31));
      const px=x+vx*u,py=y-3*u*((1-u)*vy-.06*size*u);
      line(c,px,py,.023*vx,.069*(vy*(2*u-1)+.12*size*u),gold,.97*sin(PI*u),1.65);
      glow(c,px,py,5,5,fire,.72*sin(PI*u));
    }
  };
}

export {width,height,cycle,noise,gold,fire,frost,jade,glow,line,beacon,drift,
  mist,plume,water,ripple,falls,weld,birds,grass,flag,flame,eruption};
