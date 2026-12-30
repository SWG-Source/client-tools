// Redraw only the transparent overlay. The illustration and canvas use
// the same object-fit so features remain registered across screen sizes.
import {
  width,height,cycle,noise,gold,fire,frost,jade,glow,line,beacon,drift,
  mist,plume,water,ripple,falls,weld,birds,grass,flame,eruption,
} from './splash-scenery.js';
import { surveyScanners, boardingIds } from './paintings.js';
import { landmarkMotion, regionalMotion } from './splash-landmarks.js';

const {sin,cos,PI}=Math;
// Positions in the 1672 x 941 passage. The guard patrol and droids sit
// beyond the survey team. Impact light follows the bolt's arrival.
let nextCrew=0;
const patrolFire=[
  [1001,459,683,276,3.95,1.04],
  [1070,505,815,382,5.2,2.9],
];
const scoutFire=[
  [574,349,1061,403,3.25,.22],
  [730,634,900,456,4.68,1.28],
];
const smokeBank=[
  mist(1158,475,412,'#d8e6f5',13,-86,-97,.44),
  plume(1075,496,-145,274,12,'#4c5e74',.54),
  plume(1229,529,107,247,15,'#dae4f3',.52),
];
const hatchSteam=mist(1063,589,353,'#cedded',14,-96,-71,.18);
function panelHit(c,t,x,y) {
  const u=t/.83;
  if(u<0 || u>1)return;
  const power=(1-u)**4;
  glow(c,x,y,161,121,'#ff7d35',power);
  glow(c,x,y,57,44,'#fff9ca',power);
  glow(c,x,755,144,48,'#ff7434',power*.48);
  for(let i=0;i<24;i++) {
    const vx=(.21+noise(i)*.79)*(x>900?-139:161);
    const vy=167*(noise(i+93)-.74);
    const a=x+vx*u, b=y+vy*u+222*u*u;
    line(c,a,b,vx*.052,(vy+444*u)*.052,'#ffce77',(1-u)**1.4,1.8);
    glow(c,a,b,5,5,fire,power);
  }
}
function corridorBolt(c,age,x,y,tx,ty) {
  const dx=tx-x,dy=ty-y;
  const flight=.19+Math.hypot(dx,dy)/3300;
  const u=age/flight;
  if(u<0)return;
  panelHit(c,age-flight,tx,ty);
  if(u>1.25)return;
  // Let the tail reach the wall instead of popping the whole streak off.
  const head=Math.min(1,u),tail=Math.max(0,u-.25),k=head-tail;
  const px=x+tail*dx,py=y+tail*dy;
  const flash=Math.max(0,1-u*2.4)**2;
  glow(c,x,y,115,91,'#ff3012',flash);
  glow(c,x,y,40,24,'#fffbd5',flash);
  glow(c,px+dx*k*.5,769,161,47,'#ff3518',.36*sin(PI*u/1.25));
  line(c,px,py,k*dx,k*dy,'#ff1810',.18,28);
  line(c,px,py,k*dx,k*dy,'#ff1308',.84,10);
  line(c,px,py,k*dx,k*dy,'#fff6eb',1,3.4);
}

function corridor(c,t,models,still=false) {
  c.save();
  const scouts=models['boarding-2'];
  const patrol=models.boarding || scouts;
  const crew=models.survey;
  const ready=patrol?.naturalWidth;
  if(!still) {
    for(const layer of smokeBank)layer(c,t);
    glow(c,349,348,187,154,'#ff3819',.15+.10*sin(t*3.34));
    glow(c,696,506,12,10,'#ffb163',.42+.24*cos(t*3));
  }
  if(ready) {
    c.globalAlpha=1;
    c.drawImage(patrol,0,0,width,height);
    if(!still) {
      const shots=scouts ? scoutFire : patrolFire;
      for(const [x,y,tx,ty,period,phase] of shots) {
        const age=cycle((t+phase)/period)*period;
        corridorBolt(c,age,x,y,tx,ty);
        corridorBolt(c,age-.24,x,y,tx+9,ty-12);
      }
      glow(c,935,531,7,7,'#ff411b',.38+.32*cos(t*3.8));
      hatchSteam(c,t);
    }
  }
  if(crew?.naturalWidth) {
    c.globalAlpha=1;
    c.drawImage(crew,0,0,width,height);
    if(!still) {
      const [x,y]=surveyScanners[models.crewId];
      const power=.5+.46*cos(2.5*t);
      c.globalCompositeOperation='lighter';
      glow(c,x,y,69,60,'#1cbeff',.34*power);
      glow(c,x,y,13,12,'#b9ffff',.76*power);
    }
  }
  c.restore();
}

// A small departing transport on the horizon. Its texture is requested
// only for the few illustrations that have clear sky above a spaceport.
function departure(x,y,span,climb,size) {
  return (c,t,ships) => {
    if(!ships.yt1300?.naturalWidth)return;
    const u=cycle(t/29+.2), w=size/(1+u*1.8);
    c.save();
    c.translate(x+span*u,y-climb*u+7*sin(PI*u));
    c.rotate(Math.atan2(span,climb));
    c.scale(w/512,w/960);
    c.globalAlpha=.78*sin(u*PI)**.67;
    c.drawImage(ships.yt1300,-256,-256);
    glow(c,0,184,147,58,'#9cdfff',.9*sin(u*PI));
    c.restore();
  };
}

const departures={
  corellia:departure(754,177,570,145,43),
  'mos-eisley':departure(493,319,680,230,42),
  bestine:departure(985,362,-567,236,36),
  'mos-espa':departure(514,300,618,180,39),
  'mos-entha':departure(911,323,-538,205,32),
  'mos-taike':departure(542,255,583,185,38),
  'dantooine-mining-outpost':departure(903,302,-600,159,36),
};

// Draw from the muzzle to the impact. A hot white core and broad red
// falloff keep the bolts readable even at small loading-screen sizes.
function bolt(x,y,tx,ty,period,delay,weight=1) {
  const dx=tx-x,dy=ty-y, length=Math.hypot(dx,dy);
  return (c,t) => {
    const age=cycle((t+delay)/period)*period;
    const u=age/.52;
    if(u>=1.26)return;
    const k=Math.max(0,u-.25), f=Math.min(1,u)-k;
    if(f<=0)return;
    const px=x+k*dx,py=y+k*dy;
    const a=Math.min(1,f*length/56);
    glow(c,x,y,78*weight,53*weight,'#ff5228',Math.max(0,1-u*4));
    c.save();
    c.lineCap='round';
    for(const [w,color,brightness] of [[32,'#ff2a12',.10],[18,'#ff3214',.31],[9,'#ff3621',.95],[4,'#fffbd6',1]]) {
      line(c,px,py,dx*f,dy*f,color,brightness*a,w*weight);
    }
    c.restore();
    if(u>1)glow(c,tx,ty,35,26,'#ffb557',a*.8);
  };
}

// The aft gantries are farther across the basin. Each torch has its own
// duty cycle, arc length and travel along a joint in the hull.
const dockWelds=[
  // x, y, perspective scale, period, offset
  [657,514,.47,6.8,3.4], [754,489,.56,8.1,.9],
  [972,465,.69,7.4,5.9], [1068,454,.76,6.3,1.9],
  [1178,468,.81,8.6,4.5], [1357,434,.94,7.9,6.2],
  [1493,412,1,7.1,.36],
];

function shipyard(c,t) {
  weldingArcs(c,t,dockWelds);
}
function weldingArcs(c,t,joints) {
  c.save();
  c.globalCompositeOperation='lighter';
  for(const [x,y,scale,period,offset] of joints) {
    const u=cycle((t+offset)/period);
    if(u>.44)continue;
    const age=u/.44, seed=x*.21;
    const envelope=Math.min(1,age*11,(1-age)*8);
    const arc=envelope*(.75+.14*sin(27*t+seed)+.1*cos(41*t+2*seed));
    const size=.6+.4*scale;
    c.save();
    c.translate(x+scale*(age-.5)*6,y-scale*age);
    c.scale(scale,scale);
    glow(c,0,0,17,13,'#538dff',arc*.76*size);
    glow(c,0,0,12,2,'#bceaff',arc*.95);
    glow(c,0,0,4,4,'#bcefff',arc);
    glow(c,0,0,1.9,1.9,'#ffffff',envelope);
    // Ballistic flecks cool as they fall a few metres past the catwalk.
    for(let i=0;i<12;i++) {
      const a=cycle(t/(.36+.35*noise(x+i))+noise(i+y));
      const vx=22*(noise(i+x+61)-.5),vy=-7*noise(i+2*y);
      const dx=a*vx,dy=a*(vy+20*a);
      line(c,dx,dy,.07*vx,.07*(vy+40*a),i%3?'#ffab50':'#fff1b0',
        arc*(1-a*a),1.55);
    }
    c.restore();
  }
  c.restore();
}

// Sample a moving, layered noise field along each painted plume. The
// offscreen strip follows the prevailing wind (across the skyline on
// Corellia, up the mountainside on Hoth). No frame-by-frame randomness.
const smokeStyles={
  battleSoot:{axis:'right',rgb:[66,54,51],opacity:161,pitch:3},
  blastTrail:{axis:'across',rgb:[80,63,57],opacity:169,pitch:2.8},
  vapour:    {axis:'right',rgb:[254,248,225],opacity:214,pitch:.85},
  springFog: {axis:'field',rgb:[212,222,226],opacity:142,pitch:2.3},
  springFogJet:{axis:'right',rgb:[215,212,209],opacity:141,pitch:1.8},
  springSteam:{axis:'right',rgb:[255,243,229],cool:39,opacity:173,pitch:2.4},
  riverMist: {axis:'valley',rgb:[187,211,235],opacity:129,pitch:1.65},
  ridgeMist: {axis:'field',rgb:[231,238,255],opacity:134,pitch:1.9},
  mesaSand:  {axis:'field',rgb:[242,187,133],opacity:110,pitch:3.1},
  duneSand:  {axis:'field',rgb:[255,187,106],opacity:156,pitch:2.3},
  fieldDust: {axis:'field',rgb:[238,186,116],opacity:141,pitch:2.6},
  stack:     {axis:'across',rgb:[145,155,177],opacity:219,pitch:1},
  wreck:     {axis:'right',rgb:[100,101,123],opacity:163,pitch:1.45},
  steam:     {axis:'left',rgb:[249,226,179],cool:65,opacity:148,pitch:1.45},
  ash:       {axis:'left',rgb:[195,133,107],cool:66,opacity:139,pitch:1.95},
  ember:     {axis:'right',rgb:[255,159,104],cool:83,opacity:129,pitch:1.6},
  steamGlow: {axis:'right',rgb:[255,197,139],cool:66,opacity:118,pitch:1.6},
  fog:       {axis:'valley',rgb:[167,211,165],opacity:150,pitch:1.5},
  greenFog:  {axis:'valley',rgb:[108,213,157],opacity:139,pitch:1.5},
  sunMist:   {axis:'valley',rgb:[248,222,185],opacity:123,pitch:2},
  soot:      {axis:'right',rgb:[77,48,54],opacity:202,pitch:1.6},
  fumes:     {axis:'right',rgb:[169,151,161],opacity:128,pitch:2},
  kiln:      {axis:'right',rgb:[235,148,108],cool:93,opacity:135,pitch:2.2},
  stackSteam:{axis:'left',rgb:[224,204,191],cool:42,opacity:151,pitch:1.9},
  ventSteam: {axis:'right',rgb:[224,202,191],cool:42,opacity:151,pitch:1.9},
  sunSmoke:  {axis:'left',rgb:[255,239,209],cool:42,opacity:178,pitch:1.6},
  windSand:  {axis:'valley',rgb:[246,168,86],opacity:115,pitch:2.6},
  caveMist:  {axis:'valley',rgb:[82,186,194],opacity:96,pitch:2.2},
  bogMist:   {axis:'valley',rgb:[160,182,151],opacity:89,pitch:2.2},
  ruin:      {axis:'right',rgb:[85,68,76],opacity:133,pitch:2.8},
  paleAsh:   {axis:'right',rgb:[151,128,139],opacity:104,pitch:2.6},
  streetAsh: {axis:'valley',rgb:[202,180,181],opacity:88,pitch:2.6},
  ochreSand: {axis:'valley',rgb:[182,104,40],opacity:102,pitch:3},
  shadowAsh: {axis:'left',rgb:[120,83,83],cool:60,opacity:104,pitch:2.2},
  shadeMist: {axis:'valley',rgb:[176,181,186],opacity:98,pitch:2},
};
function driftingSmoke(x,y,route,seconds,kind='stack') {
  const {axis,rgb,opacity,pitch,cool=0}=smokeStyles[kind];
  const fog=axis==='valley'||axis==='field';
  const pad=Math.ceil(Math.max(12,...route.map(([,offset,r])=>1.75*r-offset)));
  let stamp,brush,frame,field;
  const length=route.at(-1)[0];
  const samples=[];
  function setup() {
    field=Float32Array.from({length:4096},(_,i)=>noise(i)*2-1);
    stamp=document.createElement('canvas');
    stamp.width=Math.ceil(length/pitch);
    stamp.height=Math.ceil((pad+Math.max(...route.map(([,offset,r])=>offset+1.75*r)))/pitch);
    brush=stamp.getContext('2d');
    frame=brush.createImageData(stamp.width,stamp.height);
    // Record distance, height and radius just once per cross section.
    for(let col=0,j=1;col<stamp.width;col++) {
      const d=col*pitch;
      while(d>route[j][0])j++;
      const [a,b,r]=route[j-1],[p,q,s]=route[j];
      const f=(d-a)/(p-a),u=d/length;
      const fade=fog?Math.min(1,5*u,5*(1-u)):Math.min(1,d/4)*(1-u*u);
      samples.push([d,pad+b+(q-b)*f,r+(s-r)*f,fade]);
    }
  }
  function sample(x,y) {
    const i=Math.floor(x),j=Math.floor(y);
    const a=i&63,b=(i+1)&63,m=(j&63)*64,n=((j+1)&63)*64;
    const u=x-i,v=y-j,s=u*u*(3-2*u),r=v*v*(3-2*v);
    return (1-r)*((1-s)*field[m+a]+s*field[m+b])+r*((1-s)*field[n+a]+s*field[n+b]);
  }
  return (c,t)=>{
    if(!stamp)setup();
    const rgba=frame.data;
    for(let col=0;col<samples.length;col++) {
      const [d,center,r,fade]=samples[col];
      // Stretch the curls along the wind so valley fog forms long wisps
      // with visible breaks rather than a uniform translucent band.
      const travel=d-t*length/seconds;
      const along=fog?travel/2.9+x:travel;
      const first=Math.max(0,Math.floor((center-1.75*r)/pitch));
      const last=Math.min(stamp.height,Math.ceil((center+1.75*r)/pitch));
      for(let row=first;row<last;row++) {
        const i=(row*stamp.width+col)*4;
        const side=(row*pitch-center)/r;
        const shear=sample(along/17,side+.11*t);
        const v=side+.38*shear+.13*sin(.12*along);
        const curl=sample((along+5*shear)/8,v*1.6-.21*t);
        const fine=sample(along/3+.6*curl,side*r/3+.26*t);
        const density=fog
          ? .47-.64*v*v+.68*curl+.22*fine+.19*shear
          :1-v*v+.46*curl+.23*fine;
        const light=31*curl+20*fine+15*v+17*shear-cool*d/length;
        rgba[i]=rgb[0]+light;
        rgba[i+1]=rgb[1]+light;
        rgba[i+2]=rgb[2]+light;
        rgba[i+3]=opacity*Math.min(1,density)*fade;
      }
    }
    brush.putImageData(frame,0,0);
    c.save();
    c.globalAlpha=1;
    if(axis==='left')c.transform(0,-pitch,-pitch,0,x+pad,y);
    else if(axis==='right')c.transform(0,-pitch,pitch,0,x-pad,y);
    else c.transform(axis==='valley'?-pitch:pitch,0,0,-pitch,x,y+pad);
    c.drawImage(stamp,0,0);
    c.restore();
  };
}

const stackSmoke=driftingSmoke(556,357,[
  [0,0,3],[9,8,6],[23,14,9],[48,22,13],[65,28,13],[89,39,15],[122,55,18],
],24);
const wreckSmoke=driftingSmoke(706,438,[
  [0,0,3],[12,13,5],[36,27,8],[72,55,14],[96,86,15],
  [122,90,18],[153,124,22],[175,148,26],[197,135,27],[253,181,36],
],32,'wreck');

function hothSignal(c,t) {
  const light=(.5+.5*cos(2*PI*t/3.8))**2;
  c.save();
  // Darken only the glass at the trough. The painted filament starts white.
  c.globalAlpha=.73*(1-light);
  c.fillStyle='#9c541c';
  c.fillRect(1627,377,9,8);
  c.globalCompositeOperation='lighter';
  glow(c,1631.5,381,32,32,'#ff931e',.68*light);
  glow(c,1631.5,381,19,6,'#ffbb48',.9*light);
  glow(c,1631.5,381,7,7,'#fff29e',light);
  c.restore();
}

// Screen-space banks in the 1672 x 941 painting. Bound each reflection
// field by the waterline, including the small midstream stone at (1286,727).
const upperReach=water(1158,681,371,74,gold,.86);
const lowerReach=water(975,804,441,119,gold,.94);
const upstream=[
  [1145,680],[1261,682],[1300,691],[1427,706],[1529,715],[1537,753],
  [1455,768],[1382,755],[1350,745],[1334,745],[1315,752],[1242,744],
  [1235,729],[1229,714],[1212,704],[1170,702],
];
const stone=[[1262,728],[1271,721],[1285,719],[1307,724],[1317,733],[1276,734]];
const downstream=[
  [966,858],[1024,837],[1110,826],[1142,801],[1219,794],[1295,794],
  [1370,802],[1414,806],[1401,825],[1396,846],[1342,863],[1286,900],
  [1276,932],[963,932],
];

const artBounds=[[0,0],[width,0],[width,height],[0,height]];
function reach(c,t,draw,...edges) {
  c.save();
  c.beginPath();
  for(const points of edges) {
    c.moveTo(...points[0]);
    for(let i=1;i<points.length;i++)c.lineTo(...points[i]);
    c.closePath();
  }
  c.clip('evenodd');
  draw(c,t);
  c.restore();
}

// Follow the separate wet channels either side of the central boulder.
// Each row gives the lip, the bend over the edge, the foot and the width.
const rivulets=[
  [1246,752,1256,756,1250,782,4],
  [1259,755,1268,757,1264,783,3],
  [1289,755,1279,755,1273,785,5],
  [1313,761,1304,761,1299,788,5],
  [1383,771,1373,770,1367,794,6],
  [1397,773,1389,772,1383,796,5],
  [1416,779,1409,779,1393,800,7],
  [1454,773,1430,787,1408,796,7],
];

function creek(c,t) {
  reach(c,t,upperReach,upstream,stone);
  reach(c,t,lowerReach,downstream);
  c.save();
  c.lineCap='round';
  for(const [x,y,bx,by,end,bottom,w] of rivulets) {
    for(let i=0;i<9;i++) {
      const phase=noise(x+i);
      const u=cycle(t/(.83+.48*phase)+noise(i+by));
      const offset=(phase-.5)*w;
      const px=x+2*(bx-x)*u+(x-2*bx+end)*u*u+offset;
      const py=y+2*(by-y)*u+(y-2*by+bottom)*u*u;
      const du=.045+.04*noise(i+end);
      const dx=2*((1-u)*(bx-x)+u*(end-bx))*du;
      const dy=2*((1-u)*(by-y)+u*(bottom-by))*du;
      const shine=sin(PI*u)*(.26+.47*noise(i+bottom));
      line(c,px,py,dx,dy,i%4?'#fff1d6':'#b4c6e7',shine,.8+.75*phase);
    }
    // Small flecks spread downstream where each trickle meets the pool.
    for(let i=0;i<5;i++) {
      const u=cycle(t/(.94+.45*noise(i+x))+noise(i+y));
      line(c,end+w*(noise(i+end)-.5)-u*9,bottom+u*4+sin(u*7+i),2+u*3,.2,
        '#fff1d6',.63*sin(PI*u),1.05);
    }
  }
  c.restore();
}

// Keep the far side of each ripple behind the drinking animal's muzzle
// or the wading feet. The lower arc remains visible on the reflection.
const drinking=ripple(1514,666,83,4.7);
const wading=ripple(1110,701,101,5.2);
const sunlitPool=water(827,690,510,53,'#ffedc6');
const hoofLine=[
  [849,680],[997,680],[997,688],[1016,688],[1016,680],
  [1127,680],[1134,693],[1145,693],[1143,680],
  [1153,680],[1146,699],[1161,699],[1168,680],
  [1197,680],[1201,701],[1215,701],[1212,680],[1358,680],
  [1358,755],[944,755],[916,728],[880,713],[859,710],
];
function etyyyRipples(c,t) {
  reach(c,t,drinking,[
    [1426,647],[1492,647],[1501,655],[1507,667],[1520,667],
    [1521,647],[1566,647],[1606,660],[1606,685],[1426,685],
  ]);
  reach(c,t,wading,hoofLine);
  reach(c,t,sunlitPool,hoofLine);
}

// Outline the hanging fabric below each fixed crossbar. The last coordinate
// samples the wall or mist visible in the sliver behind a swinging hem.
const standards=[
  // Skull standard and the two narrow ties.
  [12,1364,'M1440 532 L1529 532 1522 550 1513 583 1502 605 1506 580 1490 633 1487 628 1469 674 1479 639 1479 621 1470 637 1456 680 1446 684 1436 705 1441 674 1432 682 1411 721 1380 737 1390 721 1408 702 1393 710 1415 682 1425 661 1417 673 1429 627 1437 587 1433 601 1440 567 Z'],
  [6,1640,'M1619 446 L1635 446 1637 498 1633 483 1628 550 1624 516 1619 524 1621 486 Z'],
  [4,1640,'M1604 466 L1616 461 1611 502 1607 511 1606 540 1600 551 1605 512 Z'],
  // Towers, bridge and standards on the ridge behind the ravine.
  [5.5,1399,'M1346 347 L1395 347 1390 402 1385 463 1380 446 1376 481 1368 456 1367 444 1363 455 1358 416 1354 432 1350 453 1348 405 Z'],
  [2.7,1197,'M1178 429 L1194 429 1191 456 1186 481 1180 472 Z'],
  [3.8,1270,'M1236 472 L1266 469 1264 498 1261 490 1248 517 1245 503 1233 518 Z'],
  [4.1,569,'M595 624 L618 616 616 631 596 646 599 641 579 657 590 642 589 637 Z'],
  [1.9,655,'M641 615 L650 612 648 630 645 628 642 640 Z'],
  [4.2,661,'M684 685 L717 667 711 687 693 705 698 696 670 712 Z'],
  [1.9,733,'M725 665 L731 664 728 688 725 679 Z'],
];

// Project a hanging ribbon in short sections. Bending into depth shortens
// its projected length. Each section takes its light from the local tilt.
// The cloth and occluded strip are cached per painting, with no pixel
// readback, so the gallery can also run directly from the file system.
// A streamer can be tied at the left (+1) or right (-1) instead of the
// top. Turn its local axes once, so the same cloth solver follows its length.
function hangingCloth(image,[swing,sample,path,direction=0,tethered=false],index) {
  const numbers=path.match(/\d+/g).map(Number);
  const xs=numbers.filter((_,i)=>!(i%2)),ys=numbers.filter((_,i)=>i%2);
  const x=Math.min(...xs),y=Math.min(...ys),w=Math.max(...xs)-x,h=Math.max(...ys)-y;
  const outline=new Path2D(path);
  function patch(background) {
    const tile=document.createElement('canvas');
    tile.width=w;tile.height=h;
    const b=tile.getContext('2d');
    b.translate(-x,-y);
    b.clip(outline);
    if(!background)b.drawImage(image,x,y,w,h,x,y,w,h);
    else if(direction && typeof sample==='number')b.drawImage(image,x,sample,w,5,x,y,w,h);
    else b.drawImage(image,sample.column??sample,y,5,h,x,y,w,h);
    return tile;
  }
  const behind=patch(true);
  let texture=patch(false);
  if(direction) {
    const rotated=document.createElement('canvas');
    rotated.width=h;rotated.height=w;
    const r=rotated.getContext('2d');
    r.setTransform(0,direction,1,0,0,direction>0?0:w);
    r.drawImage(texture,0,0);
    texture=rotated;
  }
  const span=texture.width,length=texture.height;
  const rows=Math.ceil(length/4),step=length/rows;
  const phase=index*2.37;
  return (c,t)=>{
    c.drawImage(behind,x,y);
    c.save();
    if(direction)c.transform(0,1,direction,0,direction>0?x:x+w,y);
    else c.translate(x,y);
    const gust=.67+.26*sin(.73*t+.007*x)+.07*sin(1.83*t+phase);
    let dx=0,dy=0,depth=0;
    for(let j=0;j<rows;j++) {
      const u=(j+.5)/rows;
      const a=2.68*t+phase-5*u+.55*sin(.94*t+phase);
      // Lines strung between two poles billow in the middle, with both
      // knots fixed. Free tails get progressively looser toward the tips.
      const bend=gust*(tethered?sin(PI*u):u)*(.32*cos(a)+.12*sin(2*a));
      const target=gust*swing*sin(PI*(j+1)/rows)*(sin(a)+.23*cos(2.4*a+u));
      const sway=tethered?(target-dx)/step:gust*swing/length*u*(3.1*sin(a)+.84*cos(2.4*a+u)-1);
      const rise=tethered?step:step/Math.hypot(1,sway,bend);
      const widthScale=1+depth/1200;
      c.save();
      c.translate(dx+span*(1-widthScale)*.5,dy);
      c.transform(widthScale,0,sway*rise/step,rise/step,0,0);
      c.globalAlpha=1-Math.max(0,bend)*.35;
      c.drawImage(texture,0,j*step,span,step+.55,0,0,span,step+.55);
      c.restore();
      dx+=sway*rise;
      dy+=rise;
      depth+=bend*rise;
    }
    c.restore();
  };
}

function wind(fabric,rate=1) {
  const cache=new WeakMap();
  return (c,t)=>{
    const image=c.canvas?.previousElementSibling;
    if(!image?.naturalWidth)return;
    if(!cache.has(image))cache.set(image,fabric.map((spec,i)=>hangingCloth(image,spec,i)));
    c.save();
    c.globalAlpha=1;
    for(const draw of cache.get(image))draw(c,t*rate);
    c.restore();
  };
}

// Follow a wind current from the first point to the last in screen space.
// Each section gives its actual position and half-width in the painting.
function fogBank(points,speed,kind='fog') {
  const [x,y]=points[0];
  const dir=smokeStyles[kind].axis==='field'?1:-1;
  const route=points.map(([px,py,r])=>[(px-x)*dir,y-py,r]);
  return driftingSmoke(x,y,route,route.at(-1)[0]/speed,kind);
}
const behindSpires=fogBank([
  [1418,678,9],[1358,692,16],[1290,704,22],[1234,719,21],
  [1184,715,15],[1136,707,19],[1074,690,21],[1015,669,17],
],7);
function distantFog(c,t) {
  // Three rock silhouettes break up the far bank. Wisps nearer the
  // viewer pass in front of their bases on a different current.
  reach(c,t,behindSpires,[
    [1015,550],[1420,550],[1420,756],[1350,746],[1366,563],
    [1335,607],[1313,649],[1309,608],[1278,667],[1250,735],
    [1155,738],[1153,705],[1145,714],[1143,677],[1132,685],
    [1114,726],[1088,712],[1089,656],[1079,664],[1056,697],
    [1040,687],[1064,573],[1015,602],
  ]);
}

const valleyFog=[
  distantFog,
  fogBank([[920,651,7],[839,648,13],[776,626,17],[727,615,11],[660,631,10]],5),
  fogBank([[1184,818,18],[1117,809,25],[1062,776,14],[1001,755,12],
    [948,748,10],[894,725,14],[810,710,8]],12),
  fogBank([[1415,718,11],[1374,725,11],[1322,716,13],[1262,728,17],
    [1193,748,12],[1150,771,12]],9),
  fogBank([[1177,801,9],[1141,809,16],[1054,834,21],[980,859,18],
    [907,862,11]],14,'greenFog'),
  fogBank([[955,863,11],[847,883,17],[774,910,13],[707,898,13],
    [637,908,15],[554,891,15]],16,'greenFog'),
  fogBank([[816,811,7],[751,804,10],[705,790,8],[669,783,6]],11,'greenFog'),
];

function trailLights(c,t) {
  c.save();
  c.globalCompositeOperation='lighter';
  // Warm window light falls just below the eaves, between the dark ribs.
  for(const [x,y] of [[1194,218],[1239,221]]) {
    glow(c,x,y,33,22,'#ff8e29',.45);
    glow(c,x,y,9,12,'#ffcc65',.68);
  }
  glow(c,1217,231,62,21,'#ed8b38',.12);
  // Lantern, glass and the spill on the boards pulse as one fixture.
  for(const [x,y,period,phase] of [[1096,637,4.8,0],[862,833,5.3,2.4]]) {
    const pulse=(.5+.5*cos(2*PI*t/period+phase))**1.5;
    glow(c,x,y,39,45,'#ff9e32',.09+.55*pulse);
    glow(c,x,y,13,16,'#ffbd5c',.14+.72*pulse);
    glow(c,x-1,y,5,8,'#fff1bd',.24+.6*pulse);
    glow(c,x-13,y+39,34,11,'#ffa43d',.24*pulse);
  }
  c.restore();
}

// The loose parts of the torn pennants start below the rigging. Leave
// both ends of each cable and the antenna masts in the painting.
const lokPennants=[
  [5.6,794,'M816 318 L881 318 876 337 876 327 858 353 859 347 851 365 854 352 844 361 846 354 835 361 838 347 823 339 819 345 814 337 804 353 808 339 798 347 809 333 Z'],
  [1.9,896,'M904 343 L944 346 926 355 918 359 916 353 909 355 910 350 906 353 Z'],
  [3.2,1547,'M1563 278 L1595 273 1605 265 1604 283 1602 275 1593 287 1593 281 1586 293 1583 287 1573 290 1563 296 1566 286 Z'],
  [2.1,1391,'M1338 277 L1389 274 1388 284 1385 280 1363 291 1355 288 1348 292 1349 286 1344 287 Z'],
  [2.3,501,'M516 458 L565 455 564 467 561 463 552 477 547 471 541 480 531 469 529 474 520 467 Z'],
  [3.5,767,'M776 417 L824 415 817 459 811 450 794 468 783 459 780 449 770 462 Z'],
];

// White steam cools and blows left as it leaves the sulfur pools.
// Nearer vents have larger curls and a faster apparent rise.
const backVent=driftingSmoke(720,595,[
  [0,0,9],[15,9,17],[33,20,16],[48,50,21],[70,61,26],[89,85,19],[126,128,27],
],16,'steam');
const bankVent=driftingSmoke(734,757,[
  [0,0,14],[20,4,25],[42,26,22],[62,30,30],[76,68,41],
  [95,94,39],[117,79,36],[151,102,42],
],13,'steam');
const nearVent=driftingSmoke(837,821,[
  [0,0,20],[16,14,23],[32,31,21],[60,27,18],[92,46,25],
],7,'steam');
const crater=eruption(823,170,63,-244);
function lokVolcanics(c,t) {
  // The summit is miles behind the outpost. Slow only this eruption.
  crater(c,t*.39);
  backVent(c,t);
  bankVent(c,t+12);
  // The lowest vent sits behind the sharp ridge in the foreground.
  reach(c,t+26,nearVent,[
    [692,706],[927,706],[927,834],[842,817],[779,797],[692,765],
  ]);
}

const lavaFlow={seconds:3.45,highlight:'#ffec86',shade:'#ff8219',width:1.85};

// Interpolate between the edge curves of a sloping lip. Accelerate along
// each strand and clip the moving highlights against the painted banks.
function spillway(left,right,area,count,flow=lavaFlow) {
  const strands=Array.from({length:count},(_,i)=>{
    const v=noise(i+left[0]);
    return left.map((n,j)=>n+(right[j]-n)*v);
  });
  function pour(c,t) {
    c.lineCap='round';
    for(let i=0;i<strands.length;i++) {
      const [x,y,bx,by,end,base]=strands[i];
      const u=cycle(t/(flow.seconds+.91*noise(i))+noise(i+left[1]));
      const du=.025+.049*noise(i+16);
      const dx=(bx-x)*(1-u)+(end-bx)*u,dy=(by-y)*(1-u)+(base-by)*u;
      const px=x+u*(dx+bx-x),py=y+u*(dy+by-y);
      line(c,px,py,2*du*dx,2*du*dy,i%5?flow.highlight:flow.shade,
        (.21+.33*noise(i+58))*sin(PI*u),.82+flow.width*noise(i+323));
    }
  }
  return (c,t)=>reach(c,t,pour,area);
}

const lavaSheets=[
  spillway([984,555,953,559,930,691],[1062,537,1023,549,996,701],[
    [978,554],[1062,536],[1046,663],[1035,699],[926,699],[944,615],[963,569],
  ],99),
  spillway([1168,513,1145,516,1110,710],[1260,498,1218,515,1183,691],[
    [1151,516],[1263,497],[1203,693],[1109,701],[1135,565],
  ],96),
  spillway([1359,483,1317,484,1282,666],[1492,464,1444,482,1426,696],[
    [1341,485],[1496,462],[1469,577],[1340,628],[1332,663],[1283,667],[1319,508],
  ],143),
];

const summit=eruption(994,166,101,-130);
const summitAsh=driftingSmoke(838,215,[
  [0,0,10],[23,29,23],[47,73,34],[74,81,37],[91,123,43],
  [126,162,36],[158,142,42],[194,138,66],[250,197,86],
],35,'ash');
const hillsideVent=driftingSmoke(555,430,[
  [0,0,6],[18,15,15],[47,30,23],[79,53,28],[124,107,32],
],24,'ember');
const pillarSteam=driftingSmoke(806,689,[
  [0,0,32],[20,7,41],[43,21,34],[77,25,23],[111,8,28],
],11,'ember');
const millSteam=driftingSmoke(1163,726,[
  [0,0,27],[35,6,48],[59,34,40],[84,24,36],[139,45,36],
],12,'steamGlow');

function mustafarSmoke(c,t) {
  summit(c,t*.37);
  // Smoke rolls over the rim, behind the nearer ridgeline.
  reach(c,t,summitAsh,[
    [450,0],[890,0],[890,214],[815,205],[788,200],[774,204],
    [744,204],[705,184],[641,202],[599,221],[450,221],
  ]);
  hillsideVent(c,t+31);
  reach(c,t,pillarSteam,[[724,548],[858,548],[846,690],[724,678]]);
  reach(c,t+9,millSteam,[
    [1101,566],[1320,566],[1292,663],[1244,680],[1207,728],[1092,723],
  ]);
}

// Follow the bright molten seams around the dredger. Cool, horizontal
// pool reflections would read as dark bars in the orange lava.
const currents=[
  [1290,765,1149,781,1325,823,14],
  [1310,818,1375,834,1400,882,17],
  [1398,879,1418,908,1518,950,26],
  [1351,826,1459,836,1572,916,17],
  [1341,783,1464,762,1514,770,7],
  [960,723,1159,731,1060,768,7],
  [1060,768,1002,780,1149,808,10],
  [1193,753,1039,728,920,697,6],
  [794,769,866,743,966,758,7],
];
// Mask the full silhouette, including the low shelf to the left of the
// rock. A stroke can span the rim even if its center is in the channel.
const riverRock=[
  [954,720],[957,716],[961,713],[971,713],[975,710],[981,710],
  [985,705],[996,702],[1004,704],[1014,713],[1017,717],[1025,717],
  [1025,722],[954,722],
];
function moltenCurrent(c,t) {
  reach(c,t*.4,drawCurrents,artBounds,riverRock);
}
function drawCurrents(c,t,channels=currents) {
  c.lineCap='round';
  for(const [x,y,bx,by,end,base,spread] of channels) {
    for(let i=0;i<32;i++) {
      const lane=noise(i+x)-.5;
      const u=cycle(t/(4.1+1.7*noise(i+y))+noise(i+bx));
      const dx=(bx-x)*(1-u)+(end-bx)*u,dy=(by-y)*(1-u)+(base-by)*u;
      const j=lane*spread/Math.hypot(dx,dy);
      const len=.035+.066*noise(i+442);
      line(c,x+u*(dx+bx-x)-j*dy,y+u*(dy+by-y)+j*dx,dx*len,dy*len,
        Math.abs(lane)<.3?'#fff988':'#ff9419',.56*sin(PI*u),1+noise(i+58)*1.7);
    }
  }
}

// Use projected speed in the painting so the tall, distant fall moves
// more slowly than the shorter cascades in front of it.
function waterSheet(left,right,area,count,pixelsPerSecond) {
  const seconds=(left[5]-left[1])/pixelsPerSecond;
  return spillway(left,right,area,count,{seconds,highlight:'#fffefa',shade:'#c4dcef',width:1.08});
}

// The two big falls curve left around the cliff. Keep the edges inside
// the water all the way down, including the narrow lips at the top.
const nabooFalls=[
  waterSheet([1022,451,996,463,989,717],[1027,451,1015,477,1017,717],[
    [1020,451],[1027,451],[1024,475],[1022,517],[1016,553],[1019,618],
    [1021,679],[1018,720],[988,720],[989,638],[994,592],[1000,520],[1009,477],
  ],47,31),
  waterSheet([1414,531,1366,538,1355,873],[1425,530,1414,567,1406,874],[
    [1412,531],[1426,530],[1422,556],[1422,592],[1415,665],[1414,808],
    [1408,877],[1351,877],[1356,735],[1367,653],[1380,592],[1396,551],
  ],83,72),
  // The middle pair hits a ledge, then falls again in separate channels.
  waterSheet([1204,431,1181,439,1178,609],[1208,431,1197,443,1193,610],[
    [1202,431],[1209,431],[1200,450],[1193,609],[1177,609],[1184,493],[1192,444],
  ],20,46),
  waterSheet([1237,429,1215,443,1212,607],[1242,429,1240,453,1233,606],[
    [1236,429],[1243,429],[1240,468],[1234,608],[1212,608],[1217,500],[1225,449],
  ],26,50),
  waterSheet([1194,623,1174,630,1167,841],[1203,623,1192,638,1186,844],[
    [1193,623],[1204,623],[1198,639],[1186,846],[1166,836],[1175,693],[1185,641],
  ],25,45),
];

const palaceBanners=[
  // The cloth is suspended from the crossbars, just clear of the arches.
  [4.4,1346,'M1354 383 L1374 383 1372 423 1372 460 1369 450 1365 458 1364 496 1362 497 1362 460 1351 475 Z'],
  [2.7,1551,'M1538 380 L1552 380 1550 410 1550 430 1547 431 1543 456 1536 453 1538 427 Z'],
  [1.9,1172,'M1177 332 L1188 332 1184 349 1184 370 1181 375 1177 378 Z'],
  [1.4,1073,'M1079 352 L1084 352 1084 379 1082 390 1079 392 Z'],
];

// Two smaller, more distant flocks cross at different heights and speeds.
const highBirds=birds(0,0,581);
const valleyBirds=birds(0,0,705);
function nabooBirds(c,t) {
  c.save();
  c.translate(900,121);
  c.scale(.72,.72);
  highBirds(c,t*.81+5);
  c.restore();
  c.save();
  c.translate(932,278);
  c.scale(-.56,.56);
  valleyBirds(c,t*.68+8);
  c.restore();
}

// Feather small samples of the same painting into the animated overlay.
// No pixel readback is needed, including when the gallery runs from disk.
function softSample(image,x,y,rx,ry,core=.65) {
  const tile=document.createElement('canvas');
  tile.width=2*rx;tile.height=2*ry;
  const b=tile.getContext('2d');
  b.drawImage(image,x-rx,y-ry,2*rx,2*ry,0,0,2*rx,2*ry);
  b.globalCompositeOperation='destination-in';
  b.translate(rx,ry);
  b.scale(rx,ry);
  const fade=b.createRadialGradient(0,0,core,0,0,1);
  fade.addColorStop(0,'#fff');
  fade.addColorStop(1,'#fff0');
  b.fillStyle=fade;
  b.fillRect(-1,-1,2,2);
  return tile;
}

// Cache cutouts only for the lifetime of the active illustration.
function paintedLayer(make) {
  const cache=new WeakMap();
  return (c,t)=>{
    const image=c.canvas?.previousElementSibling;
    if(!image?.naturalWidth)return;
    if(!cache.has(image))cache.set(image,make(image));
    c.save();
    c.globalAlpha=1;
    cache.get(image)(c,t);
    c.restore();
  };
}

// Painted centers, half wingspans and nearby open sky at the same height.
// The last six entries are the second flock, now in the same white plumage.
const yavinFlock=[
  [594,367,4,577],[715,347,6,694],[735,362,2,723],[739,372,8,710],
  [749,354,2,788],[765,357,11,694],[801,362,2,788],[819,328,4,798],
  [833,322,5,803],[847,337,2,876],[855,330,5,876],[956,250,5,936],
  [620,311,5],[628,344,4],[636,333,5],[644,353,4],[653,314,5],[661,325,5],
];

function whiteBirds(c,t) {
  c.save();
  for(const [i,[start,y,size]] of yavinFlock.entries()) {
    const high=y<280,from=high?804:475,span=high?358:533;
    const u=cycle((start-from)/span+t*(9+size*.76+noise(i)*2)/span);
    const x=from+span*u;
    const lift=sin(t*.58+i*5)*4+sin(t*.24+i)*3;
    const py=y+lift-.065*(x-start);
    const beat=t*(8+noise(i+23)*3)+i*4.8;
    const effort=Math.max(0,sin(t*1.15+i*.7));
    const elbow=-.26+.41*effort*sin(beat);
    const tip=-.32+.87*effort*sin(beat-.56);
    const alpha=Math.min(1,u*8,(1-u)*8)*(.55+size*.04);
    c.save();
    c.translate(x,py);
    c.rotate(.18*sin(t*.63+i));
    c.scale(size,size);
    c.globalAlpha=alpha;
    c.fillStyle='#fff6e5';
    // The wrist leads the primary feathers, with a glide between strokes.
    for(const side of [-1,1]) {
      c.beginPath();
      c.moveTo(0,.1);
      c.quadraticCurveTo(.47*side,elbow-.24,side,tip);
      c.quadraticCurveTo(.52*side,elbow-.02,0,.3);
      c.fill();
    }
    c.beginPath();
    c.ellipse(.035,.18,.15,.22,.28,0,2*PI);
    c.fill();
    c.restore();
  }
  c.restore();
}

// Move the painted cloud texture in overlapping passes. The fixed mask
// keeps the skyline, temple and foreground leaves out of both passes.
const skyEdge=[
  [323,306],[479,300],[530,170],[778,204],[800,0],[1672,0],[1672,315],
  [1600,334],[1510,326],[1470,284],[1426,259],[1352,241],[1322,199],
  [1305,96],[1236,94],[1204,195],[1179,234],[1135,246],[1120,273],
  [1062,268],[1033,323],[1004,337],[990,361],[950,372],[912,400],
  [805,398],[731,389],[618,406],[515,434],[370,393],[323,397],
];
function cloudPasses(sky,routes) {
  const clouds=routes.map(([x,y,rx,ry,dx,dy,period])=>({
    tile:softSample(sky,x,y,rx,ry,.46),x:x-rx,y:y-ry,dx,dy,period,
  }));
  return (c,t)=>{
    for(const {tile,x,y,dx,dy,period} of clouds) {
      for(const phase of [0,.5]) {
        const u=cycle(t/period+x*.013+phase);
        c.globalAlpha=sin(PI*u)**2;
        c.drawImage(tile,x+dx*(u-.5),y+dy*(u-.5));
      }
    }
  };
}
const yavinSky=paintedLayer(image=>{
  const sky=document.createElement('canvas');
  sky.width=width;sky.height=440;
  const b=sky.getContext('2d');
  reach(b,0,()=>b.drawImage(image,0,0),skyEdge);
  for(const [x,y,size,sample] of yavinFlock) {
    if(!sample)continue;
    const rx=size+6,ry=Math.ceil(size*.54)+5;
    b.drawImage(softSample(image,sample,y,rx,ry,.78),x-rx,y-ry);
  }
  // Center, radii, horizontal and vertical travel, seconds per pass.
  const driftClouds=cloudPasses(sky,[
    [592,380,264,60,-56,-4,24],[904,298,187,80,-64,-12,32],
    [1118,231,157,101,-60,-13,28],[1534,218,208,164,-67,9,31],
    [1137,62,343,124,-46,19,39],[816,158,240,112,-35,8,34],
  ]);
  return (c,t)=>{
    c.drawImage(sky,0,0);
    reach(c,t,driftClouds,skyEdge);
  };
});

// Follow the bands of fog between tree canopies, across the landing
// terrace and around the flanks of the temple. Nearer banks move faster.
const jungleMist=[
  fogBank([[586,401,19],[510,380,26],[405,383,22],[316,379,20]],3.7,'shadeMist'),
  fogBank([[976,367,17],[903,396,21],[818,411,15],[756,443,18],[674,463,24],
    [585,479,23],[517,489,16],[459,506,13]],6,'sunMist'),
  fogBank([[802,436,15],[724,481,21],[652,508,19],[576,498,14]],7,'shadeMist'),
  fogBank([[408,475,16],[355,502,20],[284,516,17],[205,507,14]],5,'shadeMist'),
  fogBank([[863,545,14],[788,560,19],[710,588,13],[655,576,13],[582,587,15],
    [493,589,13]],8,'shadeMist'),
  fogBank([[1451,317,12],[1384,349,16],[1328,357,11],[1259,368,13]],6,'sunMist'),
  fogBank([[1754,340,24],[1643,359,23],[1571,388,28],[1517,419,15]],7,'sunMist'),
  fogBank([[1507,444,24],[1429,470,26],[1344,503,23],[1293,524,21],
    [1223,581,17]],8,'shadeMist'),
  fogBank([[1460,541,14],[1407,585,22],[1341,600,11],[1257,585,14]],9,'sunMist'),
  fogBank([[1470,593,14],[1410,620,23],[1337,625,14],[1250,649,15],
    [1171,654,13],[1103,668,10]],10,'sunMist'),
  fogBank([[1143,656,17],[1031,676,14],[963,701,17],[889,725,18],
    [799,755,19],[731,736,15],[621,749,19]],12,'sunMist'),
  fogBank([[1366,669,9],[1247,702,16],[1173,723,19],[1087,756,15]],11,'shadeMist'),
  fogBank([[1232,797,14],[1160,827,15],[1091,846,17],[981,874,19],[930,856,16]],13,'shadeMist'),
];

// Tansarii's three painted hulls fly at different depths. Their wakes
// are drawn from the engine hardpoints, independent of the hull opacity.
const portTraffic=[
  {
    x:687,y:502,left:-154,right:1870,seconds:69,slope:-.147,depth:.66,
    hull:'M622 488 L655 481 661 484 678 482 683 486 714 484 Q720 483 730 491 Q745 494 751 498 Q741 512 695 518 L692 522 662 527 660 524 Q644 525 644 510 Q625 515 623 503 Q622 494 641 494 L638 485 Z',
    engines:[[629,504,5],[650,513,6]],
    // In front of the station, behind the cargo and the near hangar.
    view:[[88,421],[1672,280],[1672,720],[537,720],[536,700],[451,647],
      [366,642],[327,593],[164,590],[110,624],[89,576],[88,540],[57,507]],
  },{
    x:900,y:207,left:417,right:1080,seconds:42,slope:.105,depth:.27,
    hull:'M882 201 L895 201 899 203 908 203 912 207 917 208 917 210 904 214 887 211 884 206 889 204 Z',
    engines:[[886,206,2]],
    view:[[452,209],[608,181],[807,133],[966,130],[1016,193],[986,214],
      [966,241],[966,259],[754,259],[738,246],[735,195],[731,195],[729,231],[454,252]],
  },{
    x:1427,y:525,left:1764,right:1122,seconds:36,slope:-.089,depth:.51,
    hull:'M1407 529 L1418 521 1425 520 1428 518 1440 516 1445 522 1443 528 1433 531 1410 530 Z',
    engines:[[1441,525,2.3]],
    view:[[1263,508],[1672,468],[1672,625],[1240,621],[1241,543],[1263,539]],
  },
];
function stationShip(image,ship) {
  const {x,y,left,right,seconds,slope,depth,hull,engines,view,exhaust}=ship;
  const outline=new Path2D(hull);
  const start=(x-left)/(right-left);
  const phase=start/(1+depth*(1-start));
  const direction=Math.sign(right-left);
  function fly(c,t) {
    const u=cycle(t/seconds+phase);
    // Perspective shortens both the hull and the distance travelled
    // per second as the ship recedes. Wrap outside the visible lane.
    const v=u*(1+depth)/(1+depth*u);
    const scale=(1+depth*(1-v))/(1+depth*(1-start));
    const dx=left+(right-left)*v-x;
    c.translate(x+dx,y+slope*dx);
    c.scale(scale,scale);
    c.translate(-x,-y);
    c.save();
    c.clip(outline);
    c.drawImage(image,0,0);
    c.restore();
    c.globalCompositeOperation='lighter';
    // glow() sets an absolute alpha. Match the ship's fade at the horizon.
    const power=c.globalAlpha*(.89+.06*sin(4*t+x)+.04*cos(t*7.4));
    for(const [ex,ey,r] of engines) {
      c.save();
      c.translate(ex,ey);
      c.rotate(Math.atan(slope));
      for(let i=0;i<3;i++) {
        const length=r*(31-8*i);
        glow(c,-direction*length*.46,0,length*.6,r*(1.25-i*.4),exhaust??'#429bff',power*(.22+i*.13));
      }
      glow(c,0,0,r*2.4,r*2.4,exhaust??'#58baff',power);
      glow(c,0,0,r,r,'#edffff',power);
      c.restore();
    }
  }
  return (c,t)=>reach(c,t,fly,view);
}

const stationTraffic=paintedLayer(image=>{
  // Replace the parked silhouettes and baked-in exhaust with adjacent
  // samples of the starfield or planet before drawing the moving hulls.
  const patches=[
    [682,503,105,43,615,589],[548,520,122,34,500,461],
    [433,541,112,26,412,479],[892,207,65,17,891,171],
    [1439,525,63,14,1432,502],
  ].map(([x,y,rx,ry,sx,sy])=>[softSample(image,sx,sy,rx,ry,.82),x-rx,y-ry]);
  const ships=portTraffic.map(ship=>stationShip(image,ship));
  return (c,t)=>{
    for(const [tile,x,y] of patches)c.drawImage(tile,x,y);
    for(const fly of ships)fly(c,t);
  };
});

// Rainwater follows the two ledges at the right, the upper gorge and
// narrow breaks in the parapet. The upper stream passes behind the rail.
const upperRunoff=waterSheet([1386,38,1348,65,1337,220],[1396,31,1377,66,1365,218],[
  [1387,33],[1397,30],[1378,87],[1369,214],[1335,221],[1346,114],[1367,51],
],27,72);
const bunkerFalls=[
  (c,t)=>reach(c,t,upperRunoff,
    [[1334,21],[1402,21],[1402,177],[1334,191]],
    [[1334,195],[1335,207],[1370,200],[1370,188]],
    [[1334,212],[1370,204],[1370,215],[1334,222]]),
  waterSheet([1669,370,1626,420,1609,582],[1672,393,1643,460,1634,570],[
    [1669,368],[1672,368],[1672,411],[1650,467],[1641,550],
    [1623,581],[1604,584],[1621,502],[1644,412],
  ],41,115),
  waterSheet([1624,566,1575,588,1567,751],[1639,565,1610,592,1596,727],[
    [1624,561],[1641,563],[1610,643],[1604,709],[1580,749],
    [1565,755],[1576,639],[1590,588],
  ],42,130),
  waterSheet([935,292,926,301,910,370],[944,290,936,302,919,369],[
    [935,292],[945,289],[919,373],[910,371],
  ],9,61),
  waterSheet([986,281,981,290,971,354],[999,276,992,295,982,350],[
    [985,281],[1000,276],[982,350],[970,354],
  ],13,63),
];

const puddles=[
  [[744,787],[853,767],[1024,762],[1342,761],[1303,782],[1433,795],
    [1345,812],[1354,822],[1473,827],[1526,835],[1500,853],
    [1566,863],[1548,881],[1672,892],[1672,941],[1141,941],
    [1130,925],[1081,899],[1027,888],[968,888],[938,866],[1018,855],
    [1083,846],[1109,836],[1073,819],[1030,805],[987,816],[925,800],
    [878,808],[824,798],[794,801]],
  [[1126,850],[1141,831],[1218,833],[1242,853]],
  [[1148,907],[1195,891],[1252,889],[1302,908],[1255,923],[1188,918]],
  [[1351,901],[1395,884],[1458,884],[1508,912],[1426,910]],
];
function rainRings(c,t) {
  for(let i=0;i<177;i++) {
    const clock=t/(.87+noise(i)*.66)+noise(i+513);
    const seed=i+Math.floor(clock)*193;
    const depth=noise(seed+85);
    const x=818+depth*287+noise(seed+331)*(572-depth*38);
    const y=767+depth*171;
    const u=cycle(clock),size=.43+.57*depth;
    if(u<.16)line(c,x,y,0,-5*size*sin(u*PI/.16),'#e7f6ff',.7*(1-u/.16),1);
    c.beginPath();
    c.ellipse(x,y,(1+u*15)*size,(.55+u*3)*size,0,0,2*PI);
    c.lineWidth=.78+.61*size;
    c.strokeStyle='#c5e0f4';
    c.globalAlpha=(1-u)**1.35*(.57+.39*size);
    c.stroke();
  }
}
function bunkerRain(c,t) {
  reach(c,t,rainRings,...puddles);
}

function caveLights(c,t) {
  c.save();
  c.globalCompositeOperation='lighter';
  // Separate filaments, each casting a smaller halo with distance.
  for(const [x,y,r] of [[449,359,15],[664,510,6],[775,457,3.5]]) {
    const f=.47+.19*sin(6.8*t+x)+.16*cos(11.2*t+y)+.12*sin(19.4*t+r);
    glow(c,x,y,r*4.6,r*4.6,'#ff9e38',.64*f);
    glow(c,x,y,r*1.45,r*1.45,'#ffda80',f);
  }
  const pulse=(.5+.5*cos(2*PI*t/4.7))**1.6;
  for(const [x,y] of [[504,84],[523,96],[646,104],[664,94]]) {
    glow(c,x,y,18,17,'#ff500c',.68*pulse);
    glow(c,x,y,6,5,'#ffb232',pulse);
    glow(c,x,y,2.5,2.5,'#ffefaf',pulse);
  }
  c.restore();
}

// Exhausts on the factory floor rise faster than the distant ash column.
// Keep the larger banks behind the trusses, suspended droids and railings.
function smokeVent(x,y,route,seconds,kind,mask) {
  const draw=driftingSmoke(x,y,route,seconds,kind);
  return mask?(c,t)=>reach(c,t+x*.21,draw,mask):(c,t)=>draw(c,t+x*.21);
}
const factorySmoke=[
  // Caldera, high stack beyond the bridge and ash at the far right.
  smokeVent(750,98,[[0,0,6],[11,9,14],[28,17,16],[38,34,18],
    [53,48,22],[73,72,31],[92,116,38],[134,144,45]],26,'soot'),
  smokeVent(1001,39,[[0,0,10],[16,20,15],[33,42,23],[72,65,30]],15,'ash'),
  smokeVent(1566,90,[[0,0,13],[35,4,21],[60,24,20],[109,42,32]],23,'ash',
    [[1459,0],[1554,0],[1596,70],[1550,94],[1461,97]]),
  // Upper foundry vents, from the left furnace to the welding arms.
  smokeVent(516,389,[[0,0,8],[28,11,16],[52,32,16],[91,58,24]],10,'ember',
    [[505,308],[557,308],[600,325],[570,349],[570,394],[505,395]]),
  smokeVent(947,228,[[0,0,9],[21,13,14],[40,32,16],[63,39,15],
    [94,73,20],[123,88,20]],14,'fumes'),
  smokeVent(1042,278,[[0,0,15],[29,13,22],[61,9,22],[96,25,20]],16,'fumes'),
  smokeVent(1267,313,[[0,0,17],[42,25,21],[85,23,24],[129,38,27]],14,'fumes',
    [[1230,201],[1321,194],[1314,261],[1285,323],[1252,301]]),
  smokeVent(1459,384,[[0,0,16],[57,43,22],[107,38,41],[178,3,51]],18,'fumes',
    [[1432,208],[1496,210],[1523,254],[1572,267],[1551,339],
      [1503,293],[1461,308],[1428,326]]),
  // The gantry divides the steam on the factory floor.
  smokeVent(444,546,[[0,0,11],[29,33,17],[98,71,32]],12,'kiln',
    [[403,455],[525,456],[509,516],[468,542],[398,541]]),
  smokeVent(701,556,[[0,0,17],[51,38,26],[123,45,23],[199,38,27]],16,'fumes',
    [[703,540],[705,366],[777,373],[763,470],[781,515],[755,570]]),
  smokeVent(422,804,[[0,0,24],[58,26,31],[131,47,28]],11,'kiln'),
  smokeVent(342,803,[[0,0,32],[73,37,37],[170,89,46]],15,'shadowAsh',
    [[201,576],[400,604],[399,797],[337,803],[283,743],[218,719]]),
  smokeVent(919,897,[[0,0,41],[47,22,47],[90,6,36],[161,8,42]],12,'kiln',
    [[843,824],[956,753],[985,755],[936,774],[947,833],[1011,889],[1009,927],[836,884]]),
  smokeVent(1277,803,[[0,0,23],[35,8,34],[74,34,31],[127,56,30]],10,'steamGlow'),
  smokeVent(1606,634,[[0,0,14],[32,24,28],[72,44,31],[110,55,28],[156,84,38]],10,'kiln',
    [[1586,617],[1613,557],[1636,540],[1640,474],[1672,470],[1672,627]]),
  smokeVent(1250,948,[[0,0,42],[42,29,38],[108,88,37]],9,'kiln',
    [[1180,941],[1250,868],[1332,873],[1316,941]]),
];

function explorersLantern(c,t) {
  const flicker=.51+.19*sin(4.2*t)+.13*cos(8.7*t)+.09*sin(17*t)+.06*cos(29*t);
  const x=595+1.1*sin(9*t)+.5*sin(15*t);
  c.save();
  // Let the already white glass dim between flares. Keep the metal cage.
  c.fillStyle='#a7440d';
  c.globalAlpha=(1-flicker)*.6;
  c.fillRect(586,648,17,27);
  c.globalCompositeOperation='lighter';
  glow(c,x,663-3*flicker,10,11+9*flicker,'#ffb740',.3+flicker*.68);
  glow(c,x,662,59,53,'#ff9632',.62*flicker);
  glow(c,564,658,18,53,'#ff9b47',.28*flicker);
  glow(c,592,751,79,13,'#ffa445',.39*flicker);
  c.restore();
}

// Trace the painted curls in depth order, from the altar upward. Short
// filaments share each path but vary in speed, offset and length.
function greenArc(points,scale) {
  return beamCurl(points,10,.25,scale);
}
function beamCurl(points,seconds,brightness,green=0) {
  let curve;
  return (c,t)=>{
    if(!curve) {
      curve=new Path2D();
      curve.moveTo(points[0],points[1]);
      for(let i=2;i<points.length;i+=6)curve.bezierCurveTo(...points.slice(i,i+6));
    }
    c.save();
    c.globalCompositeOperation='lighter';
    c.lineCap='round';
    const size=green||1;
    for(let i=0;i<(green?8:15);i++) {
      const offset=noise(i+84)-.5;
      const speed=1+.24*noise(i+13);
      c.save();
      c.translate(size*(offset*22+3*sin(t*.8+i)),size*12*cos(i*5+t*.33));
      const dash=green?size*.47:1;
      c.setLineDash([dash*(30+93*noise(i)),dash*(178+95*noise(i+55))]);
      c.lineDashOffset=1050*(noise(i+3)-t*speed*size/seconds);
      c.strokeStyle=green?(i%3?'#7df38b':'#cbffa7'):(i%3?'#ac81ff':'#ccbaff');
      c.lineWidth=size*(1.1+3.2*noise(i+34));
      c.globalAlpha=brightness*(.52+.28*sin(1.5*t+i));
      c.stroke(curve);
      c.lineWidth*=3.4;
      c.globalAlpha*=.31;
      c.stroke(curve);
      c.restore();
    }
    c.restore();
  };
}
const templeVortex=[
  beamCurl([1148,431,935,412,997,342,1084,315,1228,270,1355,217,1415,136,
    1441,102,1480,73,1453,-44],22,.14),
  beamCurl([1229,249,1103,214,1051,153,1177,92,1256,56,1308,26,1388,-35],18,.15),
  beamCurl([1255,425,1340,389,1393,342,1377,292,1365,246,1253,253,1167,224,
    1051,183,980,132,1018,59,1035,24,1105,-22,1130,-53],16,.18),
];

const arenaSteam=[
  // Upper stacks and vents. Keep the lifting gear, cables and catwalk clear.
  smokeVent(631,130,[[0,0,37],[34,3,47],[68,24,46],[97,17,55],[154,61,71]],13,'stackSteam',
    [[579,127],[584,95],[611,76],[673,0],[736,0],[707,130],[647,126],[611,124]]),
  smokeVent(752,163,[[0,0,35],[32,11,37],[56,-7,46],[85,9,54],[123,46,60],[186,64,72]],14,'stackSteam',
    [[676,0],[799,0],[799,168],[774,160],[739,158],[712,166],[674,124],[617,88]]),
  smokeVent(891,247,[[0,0,14],[21,9,17],[42,27,20],[60,64,22],[101,94,27]],12,'stackSteam',
    [[803,111],[936,111],[906,240],[857,240],[854,232],[804,225]]),
  smokeVent(1135,244,[[0,0,11],[23,20,19],[39,58,20],[70,72,26],[96,99,28]],11,'ventSteam'),
  smokeVent(1271,244,[[0,0,12],[26,34,15],[53,35,23],[84,65,31],[162,94,50]],14,'ventSteam',
    [[1259,244],[1260,141],[1337,49],[1388,63],[1396,176],[1371,188],[1368,239]]),
  smokeVent(1404,180,[[0,0,19],[35,23,28],[85,46,44],[159,81,51]],16,'ventSteam',
    [[1328,109],[1387,60],[1394,139],[1414,151],[1414,174],[1375,181]]),
  smokeVent(1553,147,[[0,0,35],[35,12,37],[68,49,45],[130,98,54]],12,'ventSteam',
    [[1461,117],[1553,63],[1552,146],[1500,163],[1500,190],[1461,210]]),
  smokeVent(1561,147,[[0,0,19],[40,49,33],[71,97,39],[102,150,44]],12,'ventSteam',
    [[1559,58],[1672,16],[1672,177],[1604,166],[1592,145],[1559,143]]),
  // Leakage at the door, exhaust from the recessed floor and foreground.
  smokeVent(926,536,[[0,0,13],[23,-6,22],[38,10,17],[53,29,16],[71,35,21]],5,'stackSteam'),
  smokeVent(1219,538,[[0,0,10],[17,14,15],[36,38,18],[63,43,23]],4.9,'ventSteam'),
  smokeVent(500,639,[[0,0,28],[16,12,24],[45,27,19],[74,24,22]],6,'stackSteam'),
  smokeVent(694,651,[[0,0,15],[20,6,14],[39,3,14],[69,14,19]],4.6,'ventSteam'),
  smokeVent(865,605,[[0,0,14],[17,32,14],[37,51,11],[56,47,13],[93,69,16]],7,'ventSteam'),
  smokeVent(1316,645,[[0,0,14],[23,9,13],[48,6,16],[91,22,22]],5,'ventSteam'),
  smokeVent(1391,647,[[0,0,10],[19,3,15],[50,8,21]],4,'stackSteam'),
  smokeVent(1493,659,[[0,0,25],[21,13,21],[54,47,24],[91,65,26]],7,'ventSteam',
    [[1430,661],[1430,565],[1563,565],[1564,588],[1530,620],[1528,652]]),
  smokeVent(1597,794,[[0,0,22],[29,9,39],[65,46,45],[89,41,39],[162,75,49]],8,'ventSteam'),
];

// The standard blows out from the staff. The King's trailing hood ties,
// cloak, and the smaller pennants along the ridge have their own anchors.
const ridgeWind=wind([
  [8,190,'M1301 207 Q1312 207 1325 216 Q1341 226 1351 221 Q1362 218 1372 226 L1386 225 L1386 236 L1361 229 L1334 231 L1314 219 L1301 210 Z',1],
  [7,251,'M1304 211 L1317 216 L1331 228 L1346 234 L1361 246 L1334 239 L1321 230 Z',1],
  [5,217,'M1270 231 L1268 242 L1251 249 L1241 255 L1223 251 L1236 239 L1246 232 Z',-1],
  [6,310,'M1256 257 L1261 297 L1247 303 L1243 296 L1225 303 L1213 279 L1227 270 Z',-1],
  [3,349,'M877 364 L877 376 L850 385 L836 379 L849 371 Z',-1],
],1.22);
const marketWind=wind([
  // Torn roof cloth, front bazaar and the narrow pennant on the center pole.
  [5,706,'M278 198 L427 144 L540 53 L607 0 L752 0 L703 96 L655 181 L634 213 L596 226 L519 243 L441 296 L418 298 L457 238 L377 248 L274 222 Z M573 174 L608 99 L651 111 L648 148 Z'],
  [6,1183,'M710 91 L788 87 L880 54 L899 0 L1166 0 L1100 61 L1048 56 L986 130 L934 104 L881 124 L887 97 L749 113 L709 105 Z'],
  [5,773,'M782 83 L810 43 L843 0 L883 0 L853 37 Z'],
  [5,479,'M446 504 L519 558 L617 620 L678 606 L641 653 L579 677 L481 670 L526 657 L449 580 Z',-1,true],
  [6,712,'M573 673 L661 646 L785 607 L775 635 L677 681 L608 693 L648 661 Z',-1,true],
  [4,567,'M805 599 L833 584 L861 586 L851 594 L833 592 L804 612 Z',1],
  [3,710,'M684 658 L775 692 L772 705 L691 677 Z',-1,true],
  [3,721,'M788 690 L884 696 L891 697 L868 716 L787 710 Z',-1,true],
  [4,759,'M783 728 L862 710 L894 696 L867 724 L815 755 L782 745 Z',-1,true],
  [2,714,'M1068 723 L1117 738 L1140 736 L1108 751 L1066 744 Z',-1,true],
  [2,798,'M1011 747 L1061 760 L1109 755 L1093 793 L1031 779 Z',-1,true],
  [2,733,'M1111 749 L1169 761 L1203 757 L1154 790 L1136 769 Z',-1,true],
  [5,770,'M1487 650 L1526 648 L1613 608 L1672 574 L1672 630 L1607 666 L1571 673 L1490 707 Z',-1,true],
  [4,766,'M1472 666 L1475 707 L1433 745 L1389 765 L1417 724 Z',-1],
],.88);

const sandstorm=[
  // Wisps in the sky, then streaks spilling down the ridge.
  fogBank([[1253,123,29],[1117,176,44],[992,207,30],[881,244,34],[731,332,24]],13,'ochreSand'),
  fogBank([[1179,198,20],[1038,267,28],[952,304,35],[836,351,21],[723,411,22]],16,'windSand'),
  fogBank([[1695,257,31],[1633,291,29],[1498,311,22],[1402,338,15]],14,'windSand'),
  fogBank([[1252,339,7],[1161,363,11],[1002,391,15],[891,404,21],[753,459,20]],19,'windSand'),
  fogBank([[1696,415,17],[1570,393,17],[1476,383,14],[1386,360,9],[1343,365,11]],18,'windSand'),
  fogBank([[1421,383,14],[1301,419,17],[1170,448,24],[1063,469,23],[902,529,35],[712,561,17]],26,'windSand'),
  fogBank([[1150,421,22],[984,457,29],[869,509,27],[739,531,26]],23,'ochreSand'),
  fogBank([[1599,428,20],[1508,463,34],[1383,480,24],[1294,523,43],[1158,588,37],[997,620,18]],23,'windSand'),
  fogBank([[1426,470,31],[1314,530,34],[1188,598,44],[1079,683,32]],26,'ochreSand'),
  fogBank([[1470,499,16],[1394,545,29],[1264,631,32],[1155,687,24],[1076,711,22]],24,'windSand'),
  fogBank([[1314,631,24],[1246,671,25],[1160,716,25],[1043,751,23]],24,'windSand'),
  // Fast, shallow sheets at street level wrap around the foot of each wall.
  fogBank([[1302,718,14],[1226,771,31],[1104,828,24],[985,854,14],[815,843,15]],37,'windSand'),
  fogBank([[1036,828,19],[895,830,19],[733,793,24],[631,770,26],[543,805,10]],35,'windSand'),
  fogBank([[1185,861,11],[1041,876,13],[928,866,15],[772,854,17],[626,830,13]],44,'windSand'),
  fogBank([[1566,752,18],[1442,808,20],[1331,830,19],[1205,855,19],[1077,868,8]],43,'windSand'),
  fogBank([[1741,793,26],[1580,858,18],[1478,872,13],[1384,891,18],[1214,897,11]],52,'windSand'),
  fogBank([[1724,874,22],[1614,907,19],[1501,918,12],[1326,933,14]],62,'windSand'),
];
const bazaarChimney=smokeVent(664,390,[
  [0,0,3],[11,1,5],[28,14,9],[38,24,12],[57,24,14],[77,41,19],
  [100,32,27],[119,50,34],[154,35,41],[188,4,44],[219,-37,53],
],14,'sunSmoke',[[530,243],[650,199],[781,132],[746,277],[684,282],[681,374],[669,391],[585,379]]);

const staffRibbons=wind([
  // Loose ties only. Leave the carved heads, shafts and hanging bones still.
  [7,315,'M720 351 L719 366 L685 393 L654 410 L630 439 L643 413 L671 386 Z',-1],
  [6,318,'M718 366 L718 382 L695 414 L661 450 L672 423 L692 396 Z',-1],
  [6,613,'M696 440 L688 486 L661 522 L614 578 L631 539 L659 488 Z',-1],
  [5,530,'M575 543 L579 542 L573 569 L561 600 L552 616 L554 596 Z'],
  [6,614,'M581 544 L587 548 L594 621 L588 665 L581 624 Z'],
  [4,1598,'M1578 380 L1585 384 L1592 427 L1584 413 Z'],
  [3,1466,'M1434 484 L1440 485 L1459 518 L1454 548 L1447 512 Z'],
],.9);
const ritualStandards=wind([
  [8,774,'M797 238 L850 240 L848 363 L839 331 L821 396 L814 360 L809 369 L805 337 L797 371 Z'],
  [10,1459,'M1475 0 L1525 0 L1528 43 L1545 0 L1578 0 L1561 256 L1548 205 L1536 256 L1510 361 L1497 291 L1481 330 L1478 245 L1464 269 Z'],
],.58);

// Energy travels from the four pairs of hands into the crystal. Break the
// floor orbits into visible arcs so no light crosses a robe or standing stone.
const ritualCurrents=[
  greenArc([850,406,901,375,939,385,963,424,1005,481,1134,466,1148,536],.66),
  greenArc([1415,393,1396,374,1387,421,1356,420,1325,419,1330,393,1293,391],.6),
  greenArc([1293,407,1305,472,1214,446,1173,494],.62),
  greenArc([754,590,828,576,777,534,871,511,927,495,943,567,1028,527],.78),
  greenArc([779,600,840,592,812,533,874,528,940,527,971,594,1073,513],1.02),
  greenArc([1333,576,1326,538,1301,555,1271,543,1237,533,1243,547,1225,505],.85),
  greenArc([1327,575,1311,534,1257,579,1209,537],.65),
  greenArc([1010,552,990,597,880,607,950,635,1001,652,1062,604,1126,629],.52),
  greenArc([1134,624,1187,627,1204,633,1232,629],.43),
  greenArc([1257,629,1298,626,1321,632,1342,638],.41),
  greenArc([975,650,925,652,829,659,820,693,814,712,956,727,1086,727,
    1163,729,1263,734,1322,719],.65),
  greenArc([978,642,929,663,793,674,914,711,945,719,1044,714,1079,714],.48),
  greenArc([1081,705,1167,684,1244,733,1316,709],.48),
  greenArc([1511,718,1684,696,1697,670,1496,655],.63),
  greenArc([1349,651,1320,642,1294,639,1265,640],.39),
  greenArc([861,636,844,634,832,636,810,636],.32),
  greenArc([548,659,523,665,519,659,493,664],.37),
  greenArc([466,651,420,655,420,669,458,672],.33),
  greenArc([547,687,491,697,310,725,471,761],.59),
  greenArc([533,701,463,699,381,726,477,752],.4),
  greenArc([830,806,872,832,971,838,1011,836,1082,835,1046,815,980,820],.55),
  greenArc([1162,854,1226,856,1252,850,1232,822],.47),
];
function spellLight(c,t) {
  c.save();
  c.globalCompositeOperation='lighter';
  for(const [x,y,r] of [[853,405,18],[1412,391,15],[756,586,24],[780,596,31],[1330,568,26],[1132,621,44]]) {
    const pulse=.38+.17*sin(3*t+x)+.11*sin(5.7*t+y);
    glow(c,x,y,r,r*.78,'#a3ff97',pulse);
    glow(c,x,y,2*r,r,'#70ee83',pulse*.45);
  }
  c.restore();
}

// Aurilia's central crystal, the light globes lining the square and
// the pale mist in the gaps between the hills, huts and watchtower.
const plazaGlobes=[
  [99,548,39],[462,556,22],[554,568,14],[602,575,9],[629,578,7],[651,581,5],
  [666,583,3],[793,583,3],[798,582,4],[809,579,6],[829,574,8],
  [863,566,13],[950,559,18],[1554,542,53],
];
function crystalCourt(c,t) {
  c.save();
  c.globalCompositeOperation='lighter';
  const power=.26+.16*sin(1.55*t)+.08*sin(.7*t);
  for(const [x,y,r] of plazaGlobes) {
    const pulse=(.5+.5*cos(1.93*t-.004*x))**1.5;
    const radius=r*(1.1+.86*pulse);
    glow(c,x,y,radius,radius,'#286aff',.08+.48*pulse);
    glow(c,x,y,r*.94,r*.94,'#6bcdff',.65*pulse);
    glow(c,x,y,r*.39,r*.39,'#ebffff',.99*pulse);
    glow(c,x,y+r*1.14,r*.9,r*.2,'#508fff',.32*pulse);
    const angle=.8*t+x;
    const u=r*.79*cos(angle),v=r*.79*sin(angle);
    glow(c,x+u,y+v,r*.16,r*.16,'#a2deff',.3+.2*sin(angle));
  }
  glow(c,1198,598,88,55,'#a38cff',power);
  glow(c,1184,715,69,18,'#778bff',power*.68);
  for(const [x,y] of [[1207,344],[1149,426],[1259,377],[1112,543],[1193,552]]) {
    glow(c,x,y,14,23,'#6dbaff',.26+.2*sin(1.8*t+y));
  }
  c.restore();
}
const plazaWind=wind([
  [8,261,'M219 472 L256 473 L261 558 L246 541 L229 560 Z'],
  [5,106,'M1494 124 L1494 136 L1459 149 L1463 136 Z',-1],
],.96);
const plazaMist=[
  fogBank([[203,282,19],[122,309,21],[54,300,20],[-52,316,23]],5,'bogMist'),
  fogBank([[978,404,19],[811,380,23],[711,351,26],[620,338,24],[540,326,17]],6,'bogMist'),
  fogBank([[1111,453,14],[1048,479,14],[971,470,16],[792,496,25],[711,485,11]],6,'bogMist'),
  fogBank([[1581,389,24],[1483,414,20],[1366,440,21],[1295,464,15]],5,'bogMist'),
  fogBank([[1576,587,18],[1469,577,22],[1388,563,19],[1299,568,16]],9,'bogMist'),
  fogBank([[1101,533,13],[1030,538,16],[952,557,19],[846,569,11]],8,'bogMist'),
];
function hillsideMist(c,t) {
  // Silhouettes of the buildings and crystal stay in front of the haze.
  reach(c,t,plazaMist[0],[[-1,247],[152,247],[85,384],[-1,384]]);
  reach(c,t,plazaMist[1],[[577,280],[848,280],[916,396],[868,437],[682,435],[641,346],[599,347]]);
  reach(c,t,plazaMist[2],[[653,401],[870,401],[912,478],[817,484],[812,529],[712,529]]);
  reach(c,t,plazaMist[3],[[1320,346],[1581,346],[1469,487],[1389,490],[1371,351],[1354,354],[1352,471],[1277,470]]);
  reach(c,t,plazaMist[4],[[1384,516],[1491,516],[1491,619],[1389,620]]);
  reach(c,t,plazaMist[5],[[872,527],[932,519],[943,549],[976,550],[980,587],[872,597]]);
}

// Imperial standards on the arcade and the opposing units' field flags.
// The fallen banner is pinned to the rubble. Only its frayed ends lift.
const cityStandards=wind([
  [6,1469,'M1413 331 L1461 312 L1447 434 L1424 511 L1420 475 L1415 486 L1414 466 L1387 499 L1405 423 Z'],
  [8,1594,'M1607 250 L1668 228 L1664 338 L1651 423 L1644 404 L1628 439 L1628 419 L1611 436 L1613 413 L1578 432 L1602 364 Z'],
  [2,468,'M547 491 L547 508 L519 515 L522 507 L515 501 Z',-1],
  [2,475,'M577 485 L574 502 L549 509 L553 497 L547 496 Z',-1],
  [1,491,'M590 504 L589 514 L578 514 L579 507 Z',-1],
  [1.3,480,'M618 498 L615 511 L598 516 L601 507 L595 505 Z',-1],
  [1,482,'M863 502 L863 514 L843 517 L849 511 L841 505 Z',-1],
  [2,475,'M891 489 L890 504 L866 510 L872 502 L864 498 Z',-1],
  [1,488,'M908 504 L907 514 L895 518 L898 511 L892 508 Z',-1],
  [2.2,152,'M125 830 L153 840 L144 910 Z'],
  [2.6,888,'M414 823 L548 831 L613 853 L695 838 L718 861 L580 877 L521 856 L474 885 L449 857 Z',1,true],
],.73);
const ruinsSmoke=[
  smokeVent(390,531,[[0,0,16],[35,43,23],[82,99,29],[119,156,25],[183,193,39]],17,'ruin'),
  smokeVent(517,510,[[0,0,21],[46,64,45],[88,156,47],[117,208,26],[174,236,34],[205,290,21]],22,'ruin'),
  smokeVent(646,517,[[0,0,27],[45,79,43],[70,166,46],[111,210,40],
    [172,255,33],[238,292,48],[279,349,59],[321,378,66],[436,471,75],[552,598,93]],39,'ruin'),
  smokeVent(810,481,[[0,0,22],[33,71,28],[72,122,33],[92,179,19]],21,'paleAsh'),
  smokeVent(1156,514,[[0,0,12],[25,46,18],[47,89,16],[76,118,26],[133,188,29]],15,'ruin',
    [[1131,521],[1132,464],[1291,365],[1348,357],[1337,417],[1322,447],[1207,503]]),
  smokeVent(1252,481,[[0,0,11],[36,28,17],[65,66,22],[112,82,21],[181,141,33]],16,'paleAsh'),
  smokeVent(1426,298,[[0,0,19],[54,44,26],[111,92,32],[172,119,41],[229,173,52],[321,231,75]],26,'ruin',
    [[1372,291],[1463,158],[1497,6],[1681,-1],[1672,121],[1581,206],[1519,215],[1502,257],[1430,305]]),
  fogBank([[977,457,16],[838,484,24],[751,493,18],[604,499,15],[481,509,17]],8,'streetAsh'),
];

// Keep the current behind the foreground boulders and crystal outcrops.
const cavernPool=water(575,642,774,246,'#88eafa',.49);
const poolEdge=[
  [599,635],[947,652],[1180,662],[1185,674],[1352,674],[1369,702],
  [1351,795],[1327,853],[1234,820],[1123,854],[978,925],[893,900],
  [1015,878],[916,842],[873,827],[768,861],[729,812],[752,788],
  [846,785],[799,756],[751,742],[688,753],[655,707],[790,699],
  [744,678],[672,664],[626,684],[584,698],
];
// The two blue blades sit higher than the green pair. The reflection of
// each blade follows its own broken line in the painted water, but shares
// the blade's intensity sample. Ripple phase varies only with position.
const blades=[
  [848,192,726,80,'#268aff',797,649,909,728,900,811],
  [1397,191,1569,84,'#268aff',1297,668,1220,727,1235,789],
  [885,406,720,496,'#4dff6b',722,722,822,756,834,823],
  [1336,405,1464,476,'#4dff6b',1363,700,1265,765,1226,818],
];
function reflectedBlades(c,t,levels) {
  c.globalCompositeOperation='lighter';
  c.lineCap='round';
  for(const [i,blade] of blades.entries()) {
    const [,,,,tint,x,y,mx,my,ex,ey]=blade;
    for(let j=0;j<58;j++) {
      const u=(j+.5)/58,v=1-u;
      const sx=v*v*x+2*u*v*mx+u*u*ex,sy=v*v*y+2*u*v*my+u*u*ey;
      const wave=sin(1.8*t+.3*sy+.05*sx)+.47*sin(2.4*t-.83*sy);
      const px=sx+wave*(3+6*u),py=sy+1.5*cos(.19*sx+t*1.6);
      const energy=levels[i]*(.56+.35*wave)*sin(PI*u);
      const len=3+(4+13*u)*noise(31*i+j);
      line(c,px-len,py,len*2,.4*wave,tint,.38*energy,2.2);
      line(c,px-len*.6,py,len,.28*wave,'#c1fff8',.42*energy,1);
      if(j%4===0)glow(c,px,py,26,11,tint,.3*energy);
    }
  }
}
function crystalCave(c,t) {
  reach(c,t,cavernPool,poolEdge);
  c.save();
  c.globalCompositeOperation='lighter';
  c.lineCap='round';
  const levels=[];
  for(const [i,[x,y,ex,ey,tint]] of blades.entries()) {
    const phase=t*3.85+i*1.65;
    const pulse=.51+.29*sin(phase)+.12*sin(phase*2.7)+.06*cos(phase*5.7);
    levels.push(pulse);
    for(const [thickness,alpha] of [[34,.10],[19,.22],[10,.38]]) {
      line(c,x,y,ex-x,ey-y,tint,pulse*alpha,thickness);
    }
    line(c,x,y,ex-x,ey-y,'#eaffff',pulse*.89,4);
    glow(c,x,y,27,22,tint,pulse*.44);
  }
  reach(c,t,(ctx,time)=>reflectedBlades(ctx,time,levels),poolEdge);
  for(const [x,y] of [[76,324],[335,573],[705,482],[1282,647],[1508,394],[1633,298]]) {
    glow(c,x,y,32,52,'#2c82ff',.17+.13*sin(t*1.42+x));
  }
  c.restore();
}
const caveHaze=[
  fogBank([[789,528,12],[663,571,18],[566,605,17],[481,583,15]],7,'caveMist'),
  fogBank([[974,521,17],[900,533,12],[835,544,11],[736,556,14]],6,'caveMist'),
  fogBank([[1109,519,5],[1071,525,5],[1040,521,3]],5,'caveMist'),
];

// Keep the cape in one continuous panel. Sample a vertical strip beside
// it, so the bright lava at its hem grades into the rising steam above.
const capeWind=wind([
  [9,{column:1006},'M1127 401 L1127 454 L1136 461 L1135 495 L1123 505 L1115 499 L1106 506 '+
    'L1093 506 L1086 500 L1077 504 L1079 490 L1064 492 L1056 499 L1048 491 L1059 484 '+
    'L1036 488 L1028 479 L1041 470 L1063 461 L1041 465 L1026 466 L1012 472 L1009 466 '+
    'L1015 457 L1023 457 L1035 452 L1010 453 L1015 446 L1045 440 L1058 440 L1068 432 '+
    'L1046 434 L1048 427 L1065 419 L1092 422 Z',-1],
],1.03);
const volcanicMist=[
  smokeVent(1185,118,[[0,0,34],[24,58,49],[67,112,64],[101,186,82],[157,351,91]],31,'shadowAsh'),
  smokeVent(1292,104,[[0,0,35],[29,34,66],[87,136,73],[122,228,88]],26,'kiln'),
  smokeVent(924,460,[[0,0,25],[80,18,36],[163,78,38],[254,101,35],[381,171,51]],30,'fumes',
    [[904,468],[904,300],[1137,94],[1145,206],[1018,367],[938,398],[909,467]]),
  smokeVent(655,440,[[0,0,15],[28,40,21],[48,78,23],[89,143,29]],9,'fumes'),
  smokeVent(483,390,[[0,0,24],[39,30,36],[92,96,33]],13,'shadowAsh'),
  smokeVent(1501,483,[[0,0,21],[33,61,30],[81,106,37],[142,206,38]],11,'ventSteam'),
  smokeVent(1445,493,[[0,0,10],[29,52,17],[57,112,24]],10,'steamGlow'),
  smokeVent(896,489,[[0,0,18],[32,31,22],[81,52,29]],10,'steamGlow'),
  smokeVent(1283,487,[[0,0,24],[50,18,29],[83,38,28]],12,'steamGlow'),
  smokeVent(314,696,[[0,0,26],[44,2,24],[96,13,31],[171,77,46]],16,'ruin'),
];
const distantFountain=eruption(1237,109,76,-84);
const foundryLava=[
  spillway([667,285,675,293,672,417],[697,289,692,293,682,405],
    [[668,285],[698,288],[680,406],[670,417]],17),
  spillway([828,291,852,295,860,493],[904,294,898,299,893,491],
    [[824,289],[905,292],[897,470],[892,494],[860,492],[851,335]],67),
  spillway([1219,268,1208,277,1210,429],[1267,260,1243,268,1238,454],
    [[1217,269],[1271,256],[1252,289],[1237,458],[1208,429]],36),
  spillway([1349,258,1340,262,1340,488],[1434,244,1427,254,1407,475],
    [[1343,258],[1434,243],[1423,455],[1397,491],[1340,490],[1341,421],[1358,409],
      [1375,399],[1350,381],[1340,380]],81),
  spillway([1479,245,1475,258,1461,438],[1554,234,1528,247,1503,382],
    [[1475,244],[1555,232],[1551,268],[1531,277],[1510,380],[1460,439]],55),
];
// Under the gantry the channel forks around dark shelves and disappears
// behind the steel feet. Limit the whole stroke to the gaps between them.
const deckCurrents=[
  [1361,685,1196,697,1113,741,20],[1113,741,1147,754,1047,793,26],
  [1241,697,1152,706,1018,779,17],[1132,751,1096,783,981,784,21],
  [819,686,756,701,660,708,11],[815,700,779,710,715,737,13],
  [790,719,755,717,695,724,10],[1403,760,1348,780,1335,824,16],
  [1608,650,1569,684,1498,741,18],
];
const exposedLava=[
  [[659,709],[824,681],[804,741],[782,740],[739,758],[710,727]],
  [[994,726],[1128,696],[1348,678],[1354,704],[1281,698],[1210,722],[1176,730],
    [1142,768],[1120,809],[1076,788],[1042,799],[978,778]],
  [[1370,756],[1382,782],[1353,794],[1352,822],[1311,822],[1336,791]],
  [[1481,683],[1574,657],[1557,698],[1501,757]],
];
function belowPlatform(c,t) {
  distantFountain(c,t*.29);
  reach(c,t*.47,(ctx,time)=>drawCurrents(ctx,time,deckCurrents),...exposedLava);
}
function droidOptics(c,t) {
  c.save();
  c.globalCompositeOperation='lighter';
  for(const x of [1162,1176])glow(c,x,357,5,3,'#ff800f',.43+.17*sin(2.1*t));
  for(const [x,y] of [[981,392],[1340,400]])glow(c,x,y,14,11,'#ff820f',.41+.32*cos(2.4*t+x));
  c.restore();
}

// Deep Space: patrols bank through two gaps in the wreckage. Keep the
// gunfire on the same flight paths as the targets and behind the ribs.
const openSpace=[
  [[0,80],[878,80],[840,187],[771,246],[703,321],[629,441],[559,479],[0,483]],
  [[1090,266],[1224,214],[1394,291],[1413,362],[1392,429],[1042,428],[1009,385]],
];
function patrol(c,t,ships,x,y,w,h,period,phase,size) {
  const turns=2*PI*(phase+t/period);
  function position(a) {
    return [x+w*sin(a),y+h*sin(2*a+.4),Math.atan2(2*h*cos(2*a+.4),w*cos(a))];
  }
  const chase=.49+.14*sin(turns*3);
  for(const rebel of [false,true]) {
    const model=rebel?ships.xwing:ships.tie;
    if(!model?.naturalWidth)continue;
    const ahead=rebel===(phase<.5);
    const a=turns-(ahead?0:chase),[px,py,angle]=position(a);
    const span=size*(rebel ? 1 : .8)*(1+.11*cos(a));
    c.save();
    c.translate(px,py);
    c.rotate(angle);
    if(!rebel)c.scale(-1,1);
    c.rotate(rebel ? .32 : .27);
    if(!rebel)glow(c,0,0,span,span*.8,'#82ccff',.29);
    c.globalAlpha=.94;
    c.drawImage(model,-span*.5,-span*.5,span,span);
    if(rebel)glow(c,-.31*span,.12*span,span*.41,span*.23,'#ff7169',.9);
    else glow(c,0,0,span*.22,span*.22,'#cfeaff',.85);
    c.restore();
    if(!ships.xwing?.naturalWidth||!ships.tie?.naturalWidth)continue;
    // Alternate the lead ship between patrols so both sides fire.
    const target=turns-(ahead?chase:0);
    const [tx,ty]=position(target+.15);
    const dx=tx-px,dy=ty-py,range=Math.hypot(dx,dy);
    if(range<25)continue;
    const facing=(dx*cos(angle)+dy*sin(angle))/range;
    if(facing<.38)continue;
    const volley=cycle(t/(1.56+phase)+phase+(rebel?0:.51))*(1.56+phase);
    const color=rebel?'#ff5444':'#89ff65';
    for(const delay of [0,.15]) {
      const u=(volley-delay)*248/range;
      if(u<0||u>1)continue;
      const sx=px+u*dx,sy=py+u*dy,k=13/range;
      line(c,sx,sy,k*dx,k*dy,color,.23,3.2);
      line(c,sx,sy,k*dx,k*dy,color,.95,1.6);
      if(u>.83)glow(c,tx,ty,7,6,color,.48*(1-u)/.17);
    }
  }
}
function deepSpace(c,t,ships) {
  c.save();
  c.imageSmoothingQuality='high';
  reach(c,t,()=>{
    patrol(c,t,ships,323,311,273,93,34,.14,13);
    patrol(c,t,ships,396,179,235,62,39,.67,11);
    patrol(c,t,ships,1212,337,164,54,31,.56,10);
    if(!ships.cr90?.naturalWidth)return;
    // About 3.5 illustration pixels per second. The hull leaves view
    // behind the near arc before it wraps beyond the left edge.
    const x=-90+1000*cycle(.41+t/285);
    c.save();
    c.translate(x,405-.144*x);
    c.scale(.246,.246);
    c.globalAlpha=.92;
    c.drawImage(ships.cr90,-256,-256,512,512);
    c.globalCompositeOperation='lighter';
    for(const [u,v] of [[35,225],[51,230],[68,238],[85,243],
      [43,251],[59,258],[76,264],[35,278],[51,286],[68,295],[85,302]]) {
      glow(c,u-256,v-256,18,13,'#fe7134',.65+.09*sin(t*2.2+v));
      glow(c,u-256,v-256,8,9,'#fff8bb',.93);
    }
    c.restore();
  },...openSpace);
  c.restore();
}

// The same wind crosses the mesas and scours the slope. Speeds are
// projected pixels per second, with the distant valley moving slowest.
const canyonHaze=[
  fogBank([[99,373,15],[221,353,25],[341,302,30],[490,254,27],[618,211,23],
    [745,166,29],[913,129,22]],7,'mesaSand'),
  fogBank([[260,450,20],[410,396,23],[579,359,25],[707,339,22],
    [865,288,38],[1035,222,29],[1178,170,19]],9,'mesaSand'),
  fogBank([[289,503,15],[477,469,23],[579,440,39],[687,415,33],
    [790,388,18],[984,309,25]],12,'mesaSand'),
  fogBank([[401,518,12],[532,501,20],[666,487,25],[775,462,20],[918,410,14]],13,'mesaSand'),
  fogBank([[468,580,8],[582,569,8],[691,555,12],[788,540,10],[894,529,8]],15,'mesaSand'),
];
const kraytGusts=[
  fogBank([[305,759,10],[470,738,19],[582,709,24],[680,665,19],[777,612,9]],37,'duneSand'),
  fogBank([[415,774,10],[595,742,14],[754,709,22],[869,676,22],
    [1011,600,23],[1123,547,14]],49,'duneSand'),
  fogBank([[720,738,6],[877,697,18],[990,643,31],[1114,561,30],
    [1236,495,18],[1391,410,18]],56,'duneSand'),
  fogBank([[842,745,9],[1024,673,27],[1172,551,28],[1317,478,32],
    [1457,405,23],[1592,331,14]],65,'duneSand'),
  fogBank([[1091,610,9],[1244,540,14],[1407,466,22],[1516,376,26],
    [1624,301,24],[1731,246,17]],60,'duneSand'),
];
// Break along the wreck and snout, then around the raised foreclaw.
function kraytSand(c,t) {
  reach(c,t,()=>{
    for(const draw of canyonHaze)draw(c,t);
  },[[56,265],[457,157],[799,80],[1180,112],[1045,251],[935,313],
    [817,376],[782,413],[764,489],[785,535],[768,590],[577,584],
    [461,542],[370,493],[245,429],[320,362],[239,365],[111,416],[48,410]]);
  reach(c,t,()=>{
    for(const draw of kraytGusts)draw(c,t);
  },[[402,725],[648,630],[926,546],[983,561],[1101,520],[1205,470],
    [1403,384],[1672,191],[1672,322],[1549,365],[1482,462],[1358,495],
    [1246,569],[1214,640],[1211,678],[824,779],[455,798]]);
  // Sand spilling from the lower jaw falls into the crosswind.
  for(const [x,y,h] of [[782,493,67],[794,505,102],[801,512,92],[828,520,63],[851,522,51],[883,530,24]]) {
    for(let i=0;i<12;i++) {
      const u=cycle(t*1.32+i/12+noise(i+x)*.34);
      const dx=5*u*u+2.3*sin(x+i+t*2);
      line(c,x+dx,y+h*u*u,.26,1+u*4,'#ffdf9e',.63*sin(PI*u),.8+noise(i));
    }
  }
}

// Vapour leaves each narrow tower cap vertically before catching the wind.
const evaporators=[
  smokeVent(1554.5,484,[[0,0,1.4],[9,0,3.6],[19,3,6.8],[33,11,10],
    [47,24,11],[57,40,15],[74,51,17],[89,72,20],[107,97,22]],10.5,'vapour'),
  smokeVent(1507,543,[[0,0,1],[7,0,2.6],[15,4,4],[24,9,6],
    [32,18,7],[41,28,10],[56,45,13],[65,60,13]],11.8,'vapour'),
  drift(464,744,1159,99,460,-72,7,48,'#ffdb93',3),
];

// The two airborne transports pass behind the canopy and the hilltop
// observation posts. The hull under construction and the apron stay put.
const hideoutLane=[
  [163,424],[198,373],[199,320],[212,292],[241,273],[214,264],[239,216],
  [268,181],[310,163],[367,206],[390,207],[396,256],[404,214],[440,219],
  [488,184],[489,155],[731,80],[1470,-4],[1672,-4],[1672,66],[1623,62],
  [1584,74],[1575,0],[1549,0],[1546,58],[1535,36],[1528,82],[1504,84],
  [1459,81],[1417,90],[1387,109],[1399,137],[1386,181],[1362,183],
  [1353,124],[1347,179],[1302,195],[1275,192],[1268,119],[1261,192],
  [1228,210],[1223,236],[1167,260],[1164,226],[1156,224],[1138,242],
  [1133,158],[1125,108],[1114,126],[1106,233],[1096,256],[1093,238],
  [1060,234],[1051,148],[1043,238],[1034,246],[1021,277],[1014,304],
  [952,326],[913,366],[442,424],
];
const hideoutTraffic=[
  {
    x:359,y:353,left:85,right:1410,seconds:79,slope:-.165,depth:.34,
    hull:'M329 350 L345 344 359 343 367 345 379 347 389 353 389 358 375 364 346 362 331 358 Z',
    engines:[],view:hideoutLane,
  },{
    x:907,y:225,left:1492,right:81,seconds:51,slope:.071,depth:.31,
    hull:'M839 219 Q843 209 869 204 L878 203 881 200 900 199 914 202 924 210 973 223 974 236 952 245 951 248 919 251 919 247 863 240 844 232 Z',
    engines:[],view:hideoutLane,
  },
];
const ridgeSky=[
  [443,71],[506,63],[560,94],[624,131],[676,159],[721,128],[766,84],
  [829,30],[879,64],[925,57],[938,0],[1267,0],[1184,34],[1161,41],
  [1124,74],[1082,77],[1059,102],[1014,62],[994,58],[950,111],
  [917,99],[853,146],[808,130],[763,181],[699,206],[624,247],
  [539,237],[454,267],[499,199],[472,105],
];
const hideoutSky=paintedLayer(image=>{
  const sky=document.createElement('canvas');
  sky.width=width;sky.height=277;
  const b=sky.getContext('2d');
  reach(b,0,()=>b.drawImage(image,0,0),ridgeSky);
  const wind=cloudPasses(sky,[
    [557,210,145,58,61,-8,16],[697,158,123,92,58,-7,19],
    [842,92,146,74,49,-5,21],[1051,47,180,62,53,-4,24],
  ]);
  // Cover the original hulls with nearby mountain texture before flight.
  const far=softSample(image,341,311,48,18,.81);
  const near=softSample(image,905,175,95,21,.82);
  const traffic=hideoutTraffic.map(ship=>stationShip(image,ship));
  return (c,t)=>{
    c.drawImage(far,311,335);
    c.drawImage(near,812,185,190,80);
    reach(c,t,wind,ridgeSky);
    for(const fly of traffic)fly(c,t);
  };
});
const ridgeClouds=fogBank([[1010,153,7],[1099,125,12],[1170,117,16],
  [1238,101,12],[1312,72,9]],4,'ridgeMist');
function hideoutBirds(c,t) {
  c.save();
  c.translate(449,206);
  c.scale(.76,.76);
  highBirds(c,t*1.18+2);
  c.restore();
  c.save();
  c.translate(1052,102);
  c.scale(-.45,.45);
  valleyBirds(c,t*.93+6);
  c.restore();
}

// Follow the open channel between the shore rocks and the breaking surf.
const tidalPool=water(618,715,698,72,'#e4fcff');
function acklayPool(c,t) {
  reach(c,t,tidalPool,[[594,698],[628,716],[678,725],[806,726],[851,702],
    [988,688],[998,718],[1139,735],[1381,754],[1333,792],[1157,791],
    [1105,812],[1017,792],[967,785],[928,795],[889,772],[774,751],[645,741]]);
}

// The two distant flights vanish behind the control tower. The patrol
// ship crosses the wall and valley in front of it, behind the near trees.
const corsecSky=[
  [185,318],[208,193],[272,216],[285,239],[321,217],[361,251],[383,238],
  [360,183],[375,107],[482,80],[534,126],[581,54],[715,15],[1672,10],
  [1672,140],[1654,108],[1641,174],[1633,203],[1580,207],[1578,266],
  [1397,267],[1372,293],[1351,221],[1399,191],[1393,178],[1359,160],
  [1326,149],[1320,60],[1315,149],[1264,150],[1251,25],[1242,140],
  [1239,86],[1225,81],[1219,154],[1175,189],[1212,224],[1205,267],
  [1139,261],[1125,230],[1113,246],[1098,183],[1095,242],[1043,265],
  [995,289],[988,315],[626,334],
];
const corsecTraffic=[
  {
    x:441,y:251,left:64,right:1226,seconds:80,slope:-.094,depth:.41,
    hull:'M415 249 L427 248 429 244 450 242 454 246 467 248 464 254 454 257 419 259 Z',
    engines:[],view:corsecSky,
  },{
    x:981,y:210,left:97,right:1803,seconds:84,slope:-.025,depth:.45,
    hull:'M959 208 L965 204 978 205 987 203 992 207 1004 210 1003 214 981 217 962 215 Z',
    engines:[[961,212,.86]],view:corsecSky,
  },{
    x:1514,y:230,left:1790,right:84,seconds:55,slope:.073,depth:.36,
    hull:'M1462 236 L1473 229 1492 225 1498 221 1524 219 1532 214 1547 211 1556 214 1558 220 1568 225 1561 231 1544 236 1536 237 1537 242 1525 246 1497 246 1484 249 1478 241 1464 242 Z',
    engines:[[1563,229,1.5]],view:corsecSky,
  },{
    x:803,y:472,left:1810,right:73,seconds:47,slope:-.052,depth:.37,
    hull:'M772 470 L783 468 789 463 811 464 817 467 830 468 836 474 832 479 797 481 775 476 Z',
    engines:[[833,474,1.13]],
    view:[[243,413],[1672,365],[1672,557],[264,556],[281,512],[328,507],[315,456]],
  },
];
// Feather the mountain or sky behind each painted hull, then move the
// original silhouette. Sampling uses the artwork, including from file URLs.
function localFlights(routes,samples) {
  return paintedLayer(image=>{
    const patches=samples.map(([x,y,rx,ry,sx,sy,sh=ry])=>
      [softSample(image,sx,sy,rx,sh,.84),x-rx,y-ry,2*rx,2*ry]);
    const flights=routes.map(ship=>stationShip(image,ship));
    return (c,t)=>{
      for(const patch of patches)c.drawImage(...patch);
      for(const fly of flights)fly(c,t);
    };
  });
}
const corsecFlights=localFlights(corsecTraffic,[
  [441,251,38,14,427,223],[981,210,35,13,981,182],
  [803,472,47,14,816,447],[1514,230,72,30,1497,265,15],
]);

const valleyWind=[
  fogBank([[512,462,6],[437,451,9],[393,440,13],[333,440,10],[303,449,4]],5,'riverMist'),
  fogBank([[753,584,10],[686,599,18],[629,601,17],[581,598,12],
    [520,606,8],[439,600,6]],8,'riverMist'),
  fogBank([[718,594,6],[642,614,12],[573,601,6],[486,605,5]],11,'riverMist'),
  fogBank([[1050,714,6],[954,737,11],[885,730,19],[836,711,13],[756,694,6]],8,'riverMist'),
  grass(623,862,83,17,'#879235','#f5da7c'),grass(717,888,95,20,'#75812b','#eacf71'),
  grass(827,914,98,18,'#6f7623','#ffdc79'),grass(1047,897,108,20,'#879334','#ffe291'),
  grass(1136,934,236,26,'#828b2d','#ffdf83'),grass(1548,786,109,12,'#a29c3f','#ffe391'),
];
const hangarWelds=[[1226,511,.64,4.6,.57],[1321,509,.59,5.9,2.17]];
function hangarCrew(c,t) {
  c.save();
  c.lineCap='round';
  for(const [i,[x,y]] of hangarWelds.entries()) {
    c.save();
    c.translate(x,y);
    c.scale(i?-1:1,1);
    glow(c,-4,14,7,1.6,'#15171b',.85);
    line(c,-5,8,-1.6,5.4,'#222333',1,1.8);
    line(c,-4,8,1.8,5.3,'#181a25',1,1.9);
    line(c,-4.5,7.4,.4,-5.7,'#433834',1,3.6);
    line(c,-5.6,3,.8,4.2,'#c78742',.95,1.3);
    line(c,-4.3,0,.4,-1.1,'#d4a558',1,3.3);
    line(c,-3.1,-.6,.2,1.6,'#242937',1,2.1);
    line(c,-4.3,2.7,2.9,.4,'#ae7644',1,1.5);
    line(c,-1.4,3.1,1.4,-3.1,'#383238',1,1.5);
    c.restore();
  }
  weldingArcs(c,t,hangarWelds);
  c.restore();
}

// Open water between the overhanging branches, foreground rocks and
// the foot of the theatre cliff. The far promenade starts just above it.
const theatreWater=water(338,593,319,155,'#ffc994',.73);
const theatreShore=[
  [461,592],[640,592],[628,615],[611,633],[593,691],[567,727],
  [657,743],[650,755],[559,742],[516,731],[496,705],[450,689],
  [376,666],[347,673],[349,652],[346,639],[355,642],[371,648],
  [380,647],[389,655],[409,653],[419,630],[437,623],[463,611],
];
const walkwayLamps=[
  [1036,686,20,14],[1138,670,8,7],[1257,657,9,7],[1294,654,5,5],
  [1322,650,4,5],[1512,695,16,8],[1551,539,8,9],[1581,502,10,11],[1634,252,15,10],
];
function theatreDusk(c,t) {
  reach(c,t,theatreWater,theatreShore);
  c.save();
  for(const [x,y,w,h] of walkwayLamps) {
    const v=.53+.19*sin(6.4*t+x)+.16*cos(11.8*t+y)+.1*sin(18*t+2*x);
    c.globalCompositeOperation='source-over';
    c.globalAlpha=.39*(1-v);
    c.fillStyle='#a45418';
    c.fillRect(x-w,y-h,w*2,h*2);
    c.globalCompositeOperation='lighter';
    glow(c,x,y,w*3.6,h*4.2,'#ff8e23',.53*v);
    glow(c,x,y,w*1.44,h*1.52,'#ffd67a',.72*v);
  }
  c.restore();
}

// Visible portions of the jets, from launch to the first obstruction.
// Each parabola is specified by its apex, curvature and visible x limits.
const crystalJets=[
  [880,569,.075,860,897],[934,526,.057,901,960],[989,483,.045,942,1026],
  [1086,421,.065,1057,1115],[1118,475,.033,1067,1167],
  [1177,333,.055,1136,1211],[1340,305,.059,1284,1371],
  [1444,415,.084,1412,1471],[1434,483,.054,1408,1469],[1541,517,.061,1520,1561],
];
function crystalSpray(c,t) {
  c.save();
  c.lineCap='round';
  for(const [x,y,k,left,right] of crystalJets) {
    const duration=(right-left)*Math.sqrt(k/225);
    for(let i=0;i<52;i++) {
      const n=i+x, u=cycle(t/duration+noise(n));
      const d=left-x+(right-left)*u;
      const spray=noise(n+37)-.5;
      const px=x+d+spray*(5+Math.abs(d)*.22);
      const py=y+k*d*d-(noise(n+95)-.4)*(i%5?13:39);
      const dx=.86+1.15*noise(n+331);
      line(c,px,py,dx,dx*2*k*d,i%4?'#fffff6':'#ffe6ba',
        (.42+.5*noise(n+188))*sin(PI*u)**.56,.75+noise(n+28)*1.45);
    }
  }
  c.restore();
}
function terrace(x,y,w,dx,h) {
  return waterSheet([x,y,x+dx*.76,y+4,x+dx,y+h],
    [x+w,y,x+w+dx*.76,y+4,x+w+dx,y+h],
    [[x-2,y],[x+w+2,y],[x+w+dx+5,y+h],[x+dx-6,y+h]],
    Math.ceil(w*.77),87);
}
const crystalFalls=[
  terrace(783,614,35,-32,46),terrace(834,604,60,-23,56),
  terrace(964,591,33,-13,69),terrace(1016,570,30,-14,17),
  terrace(1068,559,43,-11,20),terrace(1164,551,66,-14,28),
  terrace(1060,585,44,-14,76),terrace(1122,581,83,-14,81),
  terrace(1304,579,43,12,83),terrace(1383,547,80,13,27),
  terrace(1443,578,54,10,25),terrace(1457,607,89,15,55),
  terrace(1532,552,43,8,23),terrace(1574,579,72,11,25),terrace(1618,606,29,13,53),
];
const basinShimmer=[water(427,654,602,77,'#ffdf9e'),water(985,662,306,106,'#ffeec0'),
  water(1228,665,470,134,'#dcffff'),water(1074,666,95,101,'#fffbe0',1.25)];
function crystalBasin(c,t) {
  reach(c,t,()=>{for(const draw of basinShimmer)draw(c,t);},
    [[411,677],[540,659],[737,651],[752,666],[1672,667],[1672,792],[1522,784],
      [1227,765],[919,742],[722,727],[563,708],[457,692]],
    [[774,724],[789,716],[827,717],[832,727],[800,728]],
    [[937,717],[956,711],[988,712],[989,722],[954,723]],
    [[1356,750],[1383,745],[1404,747],[1384,761],[1363,758]],
    [[1422,768],[1471,761],[1513,772],[1481,780],[1432,776]],
    [[1553,758],[1581,750],[1608,763],[1657,751],[1669,774],[1605,781]]);
}

const swampLane=[
  [105,345],[178,255],[239,184],[286,185],[335,213],[374,190],[428,152],
  [546,94],[669,134],[712,132],[787,111],[880,56],[1156,40],[1220,31],
  [1220,108],[1206,161],[1150,161],[1110,213],[1071,222],[1065,252],
  [1039,251],[1008,193],[996,248],[932,251],[856,298],[715,297],
  [591,286],[433,286],[332,265],[235,281],
];
const swampTraffic=[
  {
    x:837,y:224,left:30,right:1268,seconds:67,slope:-.086,depth:.39,
    hull:'M805 225 L816 221 821 216 840 215 850 221 864 223 869 228 864 231 840 233 808 230 Z',
    engines:[[807,227,1.2]],view:swampLane,
  },{
    x:1026,y:145,left:1400,right:42,seconds:47,slope:.051,depth:.29,
    hull:'M966 149 L969 142 980 138 982 132 992 128 1012 127 1019 131 1032 131 1032 128 1043 129 1045 133 1057 134 1083 145 1086 153 1063 158 1044 163 1029 162 1026 159 994 159 987 154 Z',
    engines:[[1082,151,1.6]],view:swampLane,
  },
];
// Mist pools above the water and between the banks. The rising plumes
// start at the mineral vents and bend with the wind above their rims.
const hotSprings=[
  fogBank([[163,244,10],[253,223,19],[338,248,16],[436,262,11]],4,'springFog'),
  fogBank([[226,308,7],[369,309,13],[493,339,15],[615,350,10],[750,352,7]],5,'springFog'),
  fogBank([[325,458,11],[469,451,16],[645,438,8],[865,438,15],[1086,415,14]],7,'springFog'),
  fogBank([[315,622,12],[427,635,29],[504,678,23],[647,704,16],[754,745,13]],10,'springFog'),
  fogBank([[737,768,14],[834,764,24],[917,795,36],[995,835,34],[1108,854,13]],12,'springFog'),
  fogBank([[1193,640,9],[1321,628,22],[1373,603,24],[1485,584,24],[1569,578,10]],9,'springFog'),
  fogBank([[1122,904,12],[1221,884,26],[1317,859,25],[1391,831,13]],13,'springFog'),
  fogBank([[1537,890,8],[1634,811,34],[1748,750,26]],15,'springFog'),
  smokeVent(1166,556,[[0,0,37],[64,10,37],[144,29,60],[211,82,73],[271,112,45]],15,'springSteam'),
  smokeVent(1249,622,[[0,0,15],[43,36,25],[86,69,35],[161,143,39]],12,'springSteam'),
  smokeVent(676,537,[[0,0,13],[65,12,22],[108,36,32],[160,70,36],[195,105,23]],15,'springSteam'),
  smokeVent(523,597,[[0,0,10],[43,12,17],[89,43,23],[158,82,25]],12,'springFogJet'),
  smokeVent(912,462,[[0,0,9],[54,13,17],[99,65,30],[133,120,32],[167,180,28]],19,'springSteam'),
  smokeVent(1529,492,[[0,0,11],[60,13,17],[100,38,25],[154,139,44]],13,'springSteam'),
  ...[[483,469,109],[605,420,95],[1012,466,80],[1357,436,75],[1406,425,102],[1442,474,54]].map(
    ([x,y,h])=>smokeVent(x,y,[[0,0,4],[h*.49,10,9],[h,59,15]],13,'springFogJet')),
];
const swampFlights=localFlights(swampTraffic,[
  [837,224,46,15,754,221],[1026,145,82,27,1024,98],
]);

// Flights share the sky above the Drall shipyards. The smaller craft
// follow the mountain contour behind the city and the cranes.
const drallLane=[
  [114,312],[214,308],[281,267],[349,267],[419,240],[492,215],
  [793,176],[1030,184],[1021,279],[967,309],[901,289],[858,302],
  [807,316],[788,358],[768,372],[691,380],[694,417],[578,401],
  [555,364],[520,376],[488,389],[471,299],[447,378],[333,404],[181,432],[93,421],
];
const caveFlights=[
  [652,316,1082,38,39,.063,'M618 316 L624 311 638 309 654 309 660 306 669 306 674 311 684 314 686 321 668 326 639 323 624 320 Z'],
  [581,359,43,883,54,-.089,'M565 359 L570 357 571 354 577 357 592 358 597 361 590 363 575 361 Z'],
  [661,386,812,47,70,.049,'M647 383 L654 381 668 385 678 389 670 391 658 386 Z'],
  [375,380,822,45,68,-.078,'M365 380 L375 377 385 379 382 382 368 383 Z'],
  [333,406,47,883,84,-.098,'M327 407 L331 404 338 404 341 406 329 409 Z'],
].map(([x,y,left,right,seconds,slope,hull])=>({
  x,y,left,right,seconds,slope,hull,depth:.3,view:drallLane,engines:x===652?[[683,318,1.1]]:[],
}));
const caveBanners=[
  [6.6,1499,'M1433 355 L1458 358 1477 355 1496 345 1493 561 1486 546 1481 549 1473 536 1469 531 1463 533 1458 516 1455 524 1446 504 1444 515 1435 478 Z'],
  [3.7,1210,'M1174 514 L1208 506 1207 603 1204 588 1196 615 1191 604 1186 606 1176 581 Z'],
  [2.3,567,'M1089 579 L1112 586 1141 592 1157 593 1144 599 1122 600 1106 591 Z',1,true],
  [2.7,561,'M1448 590 L1480 584 1520 567 1543 555 1535 569 1512 584 1480 593 Z',-1,true],
];
const riverBends=[
  water(509,706,179,68,'#ffe2ae',.81),water(339,763,321,57,'#ffdaa5',.9),
];
function drallRiver(c,t) {
  reach(c,t,()=>{for(const draw of riverBends)draw(c,t);},[
    [516,715],[597,706],[613,708],[562,716],[601,726],[641,735],[671,751],
    [663,768],[653,778],[548,791],[484,807],[463,807],[457,793],[434,802],
    [419,798],[396,795],[380,779],[453,778],[577,766],[619,754],
    [592,740],[551,731],
  ]);
}
const drallFlights=localFlights(caveFlights,[
  [652,316,47,15,654,338],[581,359,24,8,580,344],[661,386,21,8,658,369],
  [375,380,15,6,357,384],[333,406,11,5,332,397],
]);

// Four flights over the valley. The fourth is half hidden by the
// gantry at the far left. Leave the ship on the construction cradle.
const cultLane=[
  [145,358],[204,335],[292,292],[331,300],[414,271],[556,218],[759,202],
  [857,154],[1012,170],[1056,263],[1001,315],[943,369],[883,404],[846,357],
  [819,355],[785,414],[741,466],[651,461],[610,480],[462,435],[319,439],[145,435],
];
const cultFlights=localFlights([
  {x:229,y:406,left:42,right:1175,seconds:81,slope:-.089,depth:.45,
    hull:'M207 406 L213 401 240 401 248 406 244 410 224 412 207 411 Z',
    engines:[],view:cultLane},
  {x:535,y:376,left:42,right:1228,seconds:67,slope:-.087,depth:.31,
    hull:'M510 375 L521 374 532 370 557 374 559 378 534 382 513 380 Z',
    engines:[],view:cultLane},
  {x:620,y:413,left:25,right:1143,seconds:58,slope:-.071,depth:.28,
    hull:'M592 411 L602 409 615 405 643 409 648 413 629 419 608 420 594 417 Z',
    engines:[[594,414,1.05]],view:cultLane},
  {x:709,y:342,left:15,right:1205,seconds:41,slope:-.094,depth:.14,
    hull:'M642 343 Q642 330 651 330 L685 327 689 321 701 323 732 326 747 331 770 336 777 344 766 352 736 358 732 362 678 362 674 356 646 352 Z',
    engines:[[647,342,1.8],[663,338,1.45]],view:cultLane},
],[
  [228,406,27,8,222,383],[535,376,35,10,537,354],
  [620,413,35,11,623,390],[709,342,91,30,709,304,14],
]);

const cultFalls=[
  waterSheet([1174,590,1174,594,1171,625],[1192,590,1195,595,1185,632],
    [[1173,590],[1195,590],[1185,631],[1171,623]],15,42),
  waterSheet([1234,590,1223,596,1210,669],[1246,589,1237,594,1226,672],
    [[1233,590],[1247,589],[1225,673],[1208,668],[1224,604]],21,57),
  waterSheet([1244,590,1232,596,1220,675],[1269,589,1264,598,1251,671],
    [[1241,590],[1270,589],[1260,631],[1251,672],[1219,675],[1231,613]],37,61),
  waterSheet([1278,589,1272,595,1262,652],[1285,589,1280,596,1273,646],
    [[1276,589],[1286,589],[1275,645],[1261,654]],10,52),
  fogBank([[1152,666,6],[1197,664,12],[1231,671,9],[1259,663,6]],7,'ridgeMist'),
];
const creekWater=[
  water(935,689,266,46,'#fff6da',.75),water(1087,723,413,56,'#ffead4',.83),
  water(1179,801,509,117,'#ffeabc'),water(1416,814,61,95,'#ffc165',1.1),
];
function cultCreek(c,t) {
  reach(c,t,()=>{for(const draw of creekWater)draw(c,t);},
    [[1080,696],[1167,692],[1144,700],[1128,704],[1095,705],[1056,702]],[
    [1045,713],[986,718],[936,714],[900,716],[930,724],[1087,740],[1099,730],
    [1111,734],[1115,741],[1236,752],[1259,746],[1277,754],[1339,767],
    [1362,772],[1395,774],[1420,792],[1434,811],[1381,814],[1398,824],
    [1282,838],[1213,843],[1221,856],[1199,863],[1241,874],[1302,891],
    [1332,911],[1350,912],[1378,884],[1426,906],[1444,891],[1487,905],
    [1504,877],[1530,866],[1672,894],[1672,815],[1494,797],[1495,776],
    [1427,766],[1305,754],[1308,744],[1266,739],[1203,731],[1116,722],
    [1085,719],[1067,719],[1061,711],
  ],[[1457,819],[1467,807],[1481,800],[1507,807],[1511,819]],
    [[1443,798],[1459,783],[1475,785],[1487,800]]);
}

// Separate depth planes: the escorts pass behind the fortress, while
// the heavy transport descends across its open hangar on final approach.
const rearLane=[
  [179,226],[314,187],[446,147],[690,132],[1052,95],[1163,80],[1161,267],
  [1101,282],[1077,281],[1073,193],[1067,281],[1050,285],[1031,343],
  [921,352],[876,337],[726,341],[673,363],[512,345],[476,320],[277,303],
];
const strongholdFlights=localFlights([
  {x:737,y:258,left:61,right:1280,seconds:64,slope:.054,depth:.37,
    hull:'M707 251 L718 248 734 252 759 256 769 261 766 266 744 267 709 262 Z',
    engines:[[710,255,1]],view:rearLane},
  {x:918,y:255,left:75,right:1280,seconds:76,slope:.019,depth:.42,
    hull:'M889 253 L895 246 918 248 930 253 948 257 946 262 914 263 893 259 Z',
    engines:[[891,254,1.1]],view:rearLane},
  {x:831,y:198,left:68,right:1807,seconds:46,slope:.303,depth:.29,
    hull:'M762 186 L766 180 778 179 783 175 806 178 815 182 843 185 863 194 893 199 900 207 898 215 869 218 836 222 803 217 800 212 768 208 762 201 766 193 Z',
    engines:[[768,186,3],[769,201,3],[783,183,3],[785,198,3]],
    view:[[295,158],[430,124],[497,98],[553,107],[581,137],[609,110],
      [671,54],[820,96],[1072,64],[1672,64],[1672,564],[295,564]]},
],[
  [737,258,43,15,752,283],[918,255,42,14,953,226],[831,198,104,39,807,155,16],
]);
const fortressWelds=[[1348,478,.58,5.6,.37],[1405,462,.47,6,3.6],
  [1465,487,.65,4.8,1.2],[1523,474,.54,7.4,4.3]];
const fieldGrass=[
  grass(640,796,86,14,'#99a238','#f1da78'),grass(753,809,70,11,'#a7ac49','#ebda86'),
  grass(995,839,120,16,'#a4a345','#ffeda6'),grass(876,864,130,19,'#919440','#f7de83'),
  grass(1001,887,243,33,'#878b3a','#f8df80'),grass(1189,915,135,43,'#747f2e','#e4cb62'),
  grass(1280,927,142,22,'#8a7c2b','#e6bc65'),grass(758,898,109,27,'#586027','#d7b853'),
  grass(1254,775,95,9,'#b6ad39','#f5dc74'),grass(1412,765,82,8,'#b2a236','#f7df73'),
];

const caveLane=[
  [155,296],[238,244],[303,169],[394,147],[463,95],[546,110],[737,72],
  [981,88],[1238,104],[1185,203],[983,226],[824,298],[694,342],[332,356],
];
const afarathuFlights=localFlights([
  {x:653,y:206,left:81,right:1290,seconds:88,slope:-.045,depth:.31,
    hull:'M635 202 L650 201 663 204 672 205 671 207 661 207 661 210 642 211 635 209 Z',
    engines:[[641,209,.58]],view:caveLane},
  {x:589,y:272,left:81,right:1273,seconds:69,slope:-.045,depth:.23,
    hull:'M561 268 L575 265 585 265 596 268 617 268 617 271 598 271 599 278 566 279 561 275 Z',
    engines:[[565,275,.86]],view:caveLane},
  {x:969,y:178,left:75,right:1352,seconds:52,slope:-.056,depth:.23,
    hull:'M930 172 L944 169 950 166 970 167 973 170 990 171 1009 173 1008 176 989 176 990 188 936 189 930 183 Z',
    engines:[[934,182,1.1]],view:caveLane},
],[
  [654,206,26,8,649,189],[589,272,38,11,582,251],[969,178,54,17,964,144],
]);
const afarathuFlags=[
  [5.7,1090,'M1041 484 L1064 486 1087 483 1080 601 1074 587 1067 596 1064 571 1056 591 1053 576 1042 593 1045 575 1030 595 1041 564 Z'],
  [6.5,1499,'M1513 468 L1545 471 1571 466 1550 563 1546 551 1536 585 1532 575 1519 596 1516 588 1504 604 1508 588 1496 602 1511 568 Z'],
  [2.6,1287,'M1263 518 L1283 518 1281 585 1273 576 1269 584 1264 578 Z'],
];
const foothillMist=[
  fogBank([[142,344,7],[238,339,14],[321,341,11],[372,350,5]],5,'springFog'),
  fogBank([[288,390,7],[365,406,15],[457,391,17],[534,400,11],
    [608,413,14],[683,394,9],[724,374,7]],7,'springFog'),
  fogBank([[336,544,6],[400,524,13],[442,513,9],[488,504,4]],7,'springFog'),
  fogBank([[405,568,6],[507,554,12],[570,547,15],[633,520,9]],9,'springFog'),
  fogBank([[811,204,6],[925,181,10],[1005,158,12],[1101,124,9],[1228,105,5]],5,'ridgeMist'),
  fogBank([[958,277,4],[1056,252,8],[1164,242,9],[1250,208,5]],6,'ridgeMist'),
];
const smallFalls=[
  waterSheet([1149,759,1141,763,1139,801],[1166,756,1158,766,1157,802],
    [[1148,758],[1165,755],[1157,800],[1136,801],[1142,771]],21,38),
  waterSheet([1171,755,1163,760,1164,799],[1178,755,1172,764,1172,799],
    [[1170,756],[1179,754],[1171,798],[1163,799]],9,38),
  fogBank([[1105,806,2],[1146,800,6],[1177,805,5],[1219,811,3]],9,'ridgeMist'),
];
function mineLights(c,t) {
  c.save();
  c.globalCompositeOperation='lighter';
  for(const [x,y,r] of [[1232,581,7],[1272,516,4],[1317,565,4],[1441,555,4],
    [1475,541,5],[1456,518,3],[1280,505,2],[1105,512,2]]) {
    const a=.52+.43*sin(t*2.4+x*.037);
    glow(c,x,y,4*r,2.6*r,'#ff9335',a*.62);
    glow(c,x,y,2*r,r*.65,'#ffd572',a);
  }
  for(const [x,y] of [[1041,431],[1255,491],[988,286],[1555,359]]) {
    const a=(.5+.5*cos(2.7*t+x))**1.75;
    glow(c,x,y,14,15,'#ff3515',.83*a);
    glow(c,x,y,3,3,'#ffb258',a);
  }
  c.restore();
}

const trackLane=[
  [182,258],[334,288],[388,199],[491,209],[541,126],[767,131],
  [955,104],[1262,72],[1299,145],[1262,260],[1188,283],[1086,303],
  [1012,313],[863,305],[712,341],[518,337],[449,317],[352,316],[248,347],[176,358],
];
const trackTraffic=localFlights([
  {x:616,y:314,left:29,right:1143,seconds:66,slope:-.12,depth:.37,
    hull:'M594 316 L601 310 624 306 637 311 639 318 610 322 594 320 Z',
    engines:[[597,317,.9]],view:trackLane},
  {x:1159,y:209,left:1442,right:36,seconds:48,slope:-.082,depth:.22,
    hull:'M1111 212 L1164 192 1179 189 1197 193 1205 198 1206 208 1200 216 1141 229 1114 226 Z',
    engines:[[1198,212,1.9]],view:trackLane},
],[
  [616,314,33,12,617,290],[1159,209,74,34,1160,245,13],
]);
const trackFalls=[
  waterSheet([1213,358,1212,365,1201,413],[1229,356,1224,366,1212,415],
    [[1213,358],[1230,355],[1216,394],[1211,412],[1198,414]],16,31),
  waterSheet([1368,345,1359,364,1359,424],[1378,343,1374,361,1369,429],
    [[1367,344],[1380,342],[1372,389],[1368,429],[1357,425],[1362,361]],14,34),
  waterSheet([1420,345,1409,356,1385,429],[1438,340,1430,366,1401,437],
    [[1418,345],[1439,339],[1425,384],[1400,437],[1385,430],[1403,375]],33,39),
  terrace(632,607,40,18,37),terrace(818,750,15,26,44),
  terrace(779,772,31,10,36),terrace(719,787,44,9,33),
];
const trackMist=[
  fogBank([[208,323,6],[323,320,10],[451,315,8],[548,329,5]],3.5,'springFog'),
  fogBank([[662,394,5],[814,404,11],[937,391,8],[1065,377,6]],4,'springFog'),
  fogBank([[1006,449,6],[1114,428,10],[1190,420,15],[1259,432,12],[1322,410,7]],6,'springFog'),
  fogBank([[1244,418,4],[1307,408,14],[1360,414,11],[1419,421,7]],6,'springFog'),
  fogBank([[221,658,10],[352,633,32],[408,675,42],[508,693,26],[649,672,28],[778,681,9]],13,'springFog'),
  smokeVent(650,736,[[0,0,23],[34,12,38],[66,22,31],[99,41,38],[147,31,16]],8.7,'springSteam'),
  smokeVent(584,605,[[0,0,15],[57,28,25],[98,42,45],[153,66,47],[198,97,22]],12,'springFogJet'),
  smokeVent(484,576,[[0,0,13],[51,10,22],[99,28,32],[155,75,22]],12,'springFogJet'),
  smokeVent(1631,594,[[0,0,18],[44,24,35],[110,57,45]],10,'springSteam'),
  smokeVent(1044,478,[[0,0,7],[27,12,13],[49,25,15],[93,56,23]],9,'springSteam'),
  smokeVent(1499,469,[[0,0,12],[41,28,14],[77,56,22],[126,92,32]],11,'springFogJet'),
  smokeVent(1380,547,[[0,0,6],[25,8,10],[49,20,12]],7,'springSteam'),
  smokeVent(636,443,[[0,0,4],[24,2,9],[49,12,11]],7,'springFogJet'),
];

// Skyline behind the central spire and a second lane over the docks.
const coronetSky=[
  [342,348],[437,311],[368,202],[471,168],[683,179],[848,147],
  [1672,80],[1672,456],[1539,459],[1528,397],[1469,363],[1448,359],
  [1445,273],[1428,269],[1425,342],[1381,308],[1356,213],[1333,283],
  [1314,204],[1300,238],[1271,36],[1240,201],[1190,222],[1174,262],
  [1125,247],[1079,299],[1042,254],[1022,338],[872,320],[760,309],[402,361],
];
const dockLane=[
  [344,366],[370,315],[443,312],[431,286],[314,213],[476,158],
  [658,181],[770,120],[922,152],[1016,29],[1672,0],[1672,473],[350,457],
];
const capitalFlights=localFlights([
  {x:1581,y:436,left:1490,right:1726,seconds:32,slope:-.071,depth:.16,
    hull:'M1569 436 L1578 432 1592 434 1591 439 1576 441 Z',
    engines:[],view:coronetSky},
  {x:1529,y:294,left:1280,right:1727,seconds:37,slope:-.047,depth:.2,
    hull:'M1515 293 L1528 290 1546 294 1530 298 1515 297 Z',
    engines:[],view:coronetSky},
  {x:994,y:236,left:185,right:1301,seconds:68,slope:-.077,depth:.33,
    hull:'M963 235 L967 231 981 227 999 228 1018 234 1025 240 989 245 965 239 Z',
    engines:[],view:coronetSky},
  {x:640,y:372,left:224,right:1765,seconds:84,slope:-.1,depth:.28,
    hull:'M622 373 L632 369 650 369 658 373 641 376 625 376 Z',
    engines:[],view:dockLane},
  {x:497,y:320,left:1770,right:260,seconds:53,slope:.045,depth:.21,
    hull:'M456 313 L477 312 481 309 519 316 527 313 539 322 535 331 500 326 466 318 Z',
    engines:[[535,325,1.1]],view:dockLane},
  {x:1505,y:184,left:1855,right:136,seconds:45,slope:-.08,depth:.22,
    hull:'M1416 197 L1427 191 1424 185 1527 153 1546 152 1571 155 1594 161 1594 178 1584 181 1583 189 1556 194 1559 201 1539 207 1520 205 1482 211 1481 216 1454 218 1454 213 1423 213 1415 209 Z',
    engines:[[1581,187,2.5],[1534,182,2.4]],view:dockLane},
],[
  [1581,436,18,7,1577,419],[1530,294,22,7,1526,281],[994,236,44,14,995,209],
  [640,372,26,7,639,361,5],[497,320,57,16,498,287],[1505,184,134,55,1524,244,21],
]);

// The nearer freighter descends in front of the tall temple and slips
// behind the curved roof at the right edge. The distant ship stays beyond it.
const tyrenaNearLane=[
  [387,113],[443,120],[485,110],[520,148],[552,171],[590,155],[610,109],
  [645,78],[1672,78],[1672,262],[1641,267],[1618,274],[1606,281],
  [1605,292],[1570,300],[1546,312],[1534,321],[1522,337],[1514,355],
  [1514,372],[1531,386],[1573,396],[1573,435],[1517,409],
  [995,344],[602,301],[470,253],[454,216],[465,183],[424,157],
];
const tyrenaLane=[
  [275,272],[381,247],[449,242],[463,209],[485,157],[563,173],[605,160],
  [586,94],[654,105],[716,53],[916,38],[1116,37],[1228,73],[1213,205],
  [1194,226],[1189,279],[1173,245],[1134,226],[1108,260],[1102,326],
  [1018,328],[948,320],[729,313],[533,317],[318,349],
];
const tyrenaFlights=localFlights([
  {x:1017,y:283,left:179,right:1330,seconds:64,slope:-.031,depth:.36,
    hull:'M984 279 L1001 276 1016 273 1044 282 1049 289 1038 293 1016 291 986 286 Z',
    engines:[[988,282,1.05]],view:tyrenaLane},
  {x:725,y:196,left:144,right:1860,seconds:59,slope:.151,depth:.21,
    hull:'M665 190 L670 184 703 178 729 177 746 181 756 188 782 195 787 202 782 207 770 214 748 215 749 211 733 213 695 205 667 196 Z',
    engines:[[670,192,1.8],[710,187,1.45]],view:tyrenaNearLane},
],[
  [1017,283,46,15,1010,252],[725,196,85,29,749,148,19],
]);

// The far wall curves toward the camera. The outer sentries are slightly
// larger and stand a little lower. The deck cuts off each sphere at its feet.
const sentryDoors=[
  [456,548,75,1],[743,540,67,1],[1398,540,67,-1],[1595,548,75,-1],
];
function bubbleShield(c,t,guard,x,y,r,face) {
  const phase=t*1.6+x, power=.84+.12*sin(phase)+.04*cos(phase*2.7);
  c.save();
  c.translate(x,y);
  c.scale(face*r,r);
  glow(c,0,0,1.32,.18,'#5eaaff',.68*power);
  glow(c,0,-.02,.75,.08,'#091125',.94);
  c.globalAlpha=1;
  c.drawImage(guard,-.85,-1.61,1.7,1.7);
  c.beginPath();
  c.rect(-1.1,-2,2.2,2);
  c.clip();
  c.translate(0,-.8);
  const field=c.createRadialGradient(0,0,0,0,0,1.04);
  field.addColorStop(0,'#477dee04');
  field.addColorStop(.66,'#518aff22');
  field.addColorStop(.9,'#6cabff51');
  field.addColorStop(.948,'#87caff96');
  field.addColorStop(.962,'#cbf5ffdb');
  field.addColorStop(.975,'#4492f53a');
  field.addColorStop(1,'#336fff00');
  c.globalAlpha=power;
  c.fillStyle=field;
  c.fillRect(-1.05,-1.05,2.1,2.1);
  // Faint highlights travel along the surface without changing its diameter.
  c.globalCompositeOperation='lighter';
  for(let i=0;i<3;i++){
    const a=phase*.52+i*2.094;
    glow(c,.98*cos(a),.98*sin(a),.31,.31,'#509fff',power*.48);
  }
  c.restore();
}

const foundryShadows=new WeakMap();
function castShadow(model) {
  if(!foundryShadows.has(model)){
    const tile=document.createElement('canvas');
    tile.width=tile.height=512;
    const b=tile.getContext('2d');
    b.filter='brightness(0.14) blur(2px)';
    b.drawImage(model,0,0);
    foundryShadows.set(model,tile);
  }
  return foundryShadows.get(model);
}

// Reflect the lit side of the wet deck into the old figure's shadow.
// The reflection axis recedes toward the open door.
function gateReflection(c,image) {
  if(!image?.naturalWidth)return;
  reach(c,0,()=>{
    c.transform(-1,0,-.84,1,2685,0);
    c.drawImage(image,0,0);
  },[[1078,532],[1118,532],[1057,683],[855,678],[951,618]]);
}

function foundryGuard(c,t,models,image=c.canvas?.previousElementSibling) {
  const {ig88,droideka}=models;
  if(droideka?.naturalWidth)for(const door of sentryDoors)bubbleShield(c,t,droideka,...door);
  if(!ig88?.naturalWidth)return;
  c.save();
  // The open gate is now empty. Its backlight obscures the old painted
  // silhouette without covering the hazard stripes or the threshold.
  c.globalAlpha=1;
  gateReflection(c,image);
  const light=c.createRadialGradient(1111,500,46,1111,500,76);
  light.addColorStop(0,'#fff7bf');
  light.addColorStop(1,'#fff4bf00');
  c.fillStyle=light;
  c.fillRect(1034,425,155,108);
  // Project the model onto the deck in the direction of the long shadows.
  c.translate(1047,675);
  c.scale(.76,.76);
  c.translate(-244,-486);
  c.save();
  c.translate(0,486);
  c.transform(1,0,.86,-.58,0,0);
  c.globalAlpha=.53;
  c.drawImage(castShadow(ig88),0,-486);
  c.restore();
  glow(c,244,484,154,19,'#24131a',.78);
  for(const x of [181,305])glow(c,x,484,48,10,'#110b13',.98);
  c.drawImage(ig88,0,0);
  c.globalCompositeOperation='lighter';
  const focus=.91+.08*sin(t*2.1);
  for(const x of [234,249]){
    glow(c,x,58,12,9,'#ff2813',focus*.8);
    glow(c,x,58,3.5,3.5,'#ff6d42',focus);
  }
  c.restore();
}

// The transports pass the distant spaceport and disappear behind the
// island citadel. Keep the two docked craft at the hangars on their pads.
const vreniSky=[
  [722,0],[1672,0],[1672,308],[1451,307],[1431,290],[1395,301],
  [1386,283],[1382,230],[1376,282],[1350,277],[1343,198],[1333,189],
  [1331,144],[1327,192],[1321,186],[1316,70],[1313,97],[1309,26],
  [1305,112],[1298,100],[1280,105],[1273,126],[1264,132],[1256,216],
  [1236,226],[1230,242],[1219,240],[1215,211],[1211,239],[1188,241],
  [1183,174],[1177,220],[1173,251],[1150,266],[1153,277],[1165,283],
  [1140,293],[1128,295],[1125,260],[1120,293],[1113,215],[1108,237],
  [1103,313],[228,304],[182,268],[170,241],[212,226],
  [231,196],[275,191],[306,128],[390,97],[524,80],[619,75],[712,46],
];
const vreniFlights=localFlights([
  {x:1482,y:252,left:1294,right:1730,seconds:22,slope:-.025,depth:.26,
    hull:'M1460 247 L1470 246 1475 244 1487 246 1490 248 1507 251 1505 254 1491 257 1485 260 1465 257 1461 254 Z',
    engines:[[1462,251,.92]],view:vreniSky},
  {x:1042,y:230,left:-10,right:1780,seconds:44,slope:-.053,depth:.17,
    hull:'M991 220 L1004 218 1015 214 1040 214 1048 219 1068 220 1094 231 1091 234 1070 238 1052 241 1048 245 1011 243 1006 240 1008 236 993 234 990 230 Z',
    engines:[[996,228,1.75],[1022,230,1.14]],view:vreniSky},
],[
  [1480,252,35,12,1420,252,12],[1038,230,73,23,1014,193,15],
]);

// Grand Theater. The three airborne ships cross behind the foreground
// canopy, the stage spires and the right balcony. The hull in dry dock stays put.
const theatreSky=[
  [306,244],[352,244],[360,230],[379,229],[387,211],[366,200],
  [385,177],[418,190],[439,170],[490,171],[510,141],[546,153],
  [557,184],[574,177],[603,163],[612,136],[646,156],[638,190],
  [657,202],[649,213],[659,217],[676,208],[695,215],[703,191],
  [718,181],[740,192],[760,162],[793,152],[843,108],[1512,108],
  [1532,145],[1525,162],[1524,209],[1530,229],[1540,240],[1555,249],
  [1555,280],[1513,272],[1501,257],[1468,253],[1465,211],[1462,212],
  [1458,250],[1450,252],[1446,220],[1441,221],[1438,251],[1428,263],
  [1354,291],[1349,187],[1344,182],[1330,183],[1323,191],[1323,259],
  [1299,233],[1273,211],[1241,188],[1218,178],[1213,181],[1214,186],
  [1234,207],[1251,230],[1262,259],[1267,289],[1115,286],[1116,265],
  [1112,262],[1093,272],[1079,282],[574,283],[557,280],[543,279],
  [540,235],[530,234],[530,245],[517,247],[511,267],[326,268],
];
const theatreTraffic=localFlights([
  {x:856,y:255,left:193,right:1309,seconds:84,slope:.028,depth:.21,
    hull:'M839 254 L852 250 868 252 873 255 869 258 861 258 860 260 844 259 842 257 839 257 Z',
    engines:[[845,258,.8],[847,258,.65]],exhaust:'#ff983d',view:theatreSky},
  {x:517,y:216,left:1640,right:201,seconds:68,slope:.029,depth:.16,
    hull:'M496 218 L501 215 512 213 514 210 522 212 535 212 539 215 537 217 520 218 518 222 507 222 507 219 496 220 Z',
    engines:[[536,215,.95]],exhaust:'#ffac6f',view:theatreSky},
  {x:1026,y:200,left:120,right:1700,seconds:43,slope:.023,depth:.19,
    hull:'M973 198 L997 192 999 189 1013 186 1022 189 1044 189 1046 191 1068 191 1071 193 1080 195 1080 199 1075 204 1041 207 1043 211 1039 214 1022 215 1020 212 979 207 973 205 Z',
    engines:[[988,208,1.85],[1000,208,1.55]],exhaust:'#ff8429',view:theatreSky},
],[
  [518,216,31,10,584,216],[856,255,25,9,897,241],
  [1026,200,76,23,912,231,15],
]);
function theatreFlights(c,t) {
  // The left ship starts exactly at the tip of a radio mast.
  reach(c,t,theatreTraffic,artBounds,[[533,218],[536,218],[536,236],[532,236]]);
}

// Kor Vella. The freighter crosses in front of the shipyard and slips
// behind the promenade. The two smaller shuttles fly beyond the towers.
const korCanopy=[
  [175,394],[179,375],[185,352],[193,341],[207,324],[230,306],
  [242,312],[255,289],[264,301],[276,315],[293,311],[299,325],
  [295,336],[309,336],[302,352],[309,351],[312,342],[317,350],
  [321,335],[328,343],[336,344],[334,362],[340,357],[343,367],
  [348,366],[347,352],[354,358],[351,360],[362,366],[361,352],
  [356,350],[359,337],[368,332],[376,346],[383,337],[389,353],
  [395,343],[406,349],[398,336],[411,341],[401,329],[418,331],
  [414,324],[420,316],[398,309],[388,311],[407,291],[427,285],
];
const korFreighterLane=[
  ...korCanopy,[1340,285],[1335,332],[1308,331],[1301,339],[1287,337],
  [1284,345],[1244,347],[1240,357],[1196,362],[1182,370],[1178,381],
  [1147,388],[1143,403],[1060,410],[1047,394],[1012,395],[966,387],
  [913,390],[891,400],[820,418],[170,415],
];
// The inbound shuttle threads the gaps between the spires and gantry.
const korTransitLane=[
  ...korCanopy,[755,234],[928,234],[938,326],[970,346],[967,374],[890,380],
  [889,324],[929,258],[881,253],[834,317],[827,380],[815,380],[815,334],
  [812,334],[809,359],[800,377],[797,344],[794,339],[793,307],[787,307],
  [785,289],[782,290],[781,325],[776,328],[773,343],[767,347],[762,394],[175,398],
];
const korFreight=localFlights([
  {x:646,y:415,left:100,right:790,seconds:79,slope:.083,depth:.14,
    hull:'M633 412 L635 410 640 410 642 408 651 408 655 412 660 415 660 418 654 420 646 420 641 418 637 418 632 415 Z',
    engines:[[634,414,.51]],exhaust:'#ffcc94',view:[
      [181,370],[243,358],[303,356],[375,369],[453,357],[741,353],
      [732,410],[714,413],[709,422],[685,425],[684,441],[620,439],
      [585,429],[566,427],[533,431],[526,380],[522,379],[521,359],
      [518,359],[517,379],[511,380],[509,421],[500,409],[494,427],
      [480,434],[455,419],[444,431],[414,421],[366,433],[170,440],[175,395],
    ]},
  {x:925,y:356,left:1036,right:100,seconds:69,slope:.085,depth:-.17,
    hull:'M909 357 L912 350 917 349 925 350 939 357 941 362 931 364 915 360 Z',
    engines:[[938,360,.61]],view:korTransitLane},
  {x:680,y:359,left:70,right:1440,seconds:43,slope:.046,depth:.42,
    hull:'M622 358 L626 350 641 345 648 347 661 344 669 344 670 341 683 342 688 344 705 344 710 348 733 352 737 359 736 362 726 368 710 368 709 374 700 374 699 372 684 372 682 375 649 376 648 369 628 366 Z',
    engines:[[624,356,1.45],[627,362,.96]],exhaust:'#ffad67',view:korFreighterLane},
],[
  [646,415,22,12,596,411],[925,356,22,12,912,338,10],
  [678,359,82,28,679,391,13],
]);
const korSky=paintedLayer(image=>{
  const clouds=cloudPasses(image,[
    [586,191,68,32,-33,3,17],[790,230,78,21,-38,4,19],
    [898,161,89,54,-35,2,22],[994,134,79,43,-28,1,21],
  ]);
  const flock=birds(0,0,491);
  return (c,t)=>{
    reach(c,t,clouds,[
      [519,161],[632,161],[684,197],[733,210],[779,183],[808,182],
      [812,115],[914,104],[975,85],[1070,83],[1070,178],[1005,183],
      [1001,225],[880,217],[853,258],[702,255],[627,224],[517,224],
    ]);
    // The flock rises above the peaks and passes behind the overhanging bough.
    reach(c,t,()=>{
      c.transform(.72,.09,0,.72,521,191);
      flock(c,t*.97+2);
    },[[516,171],[659,171],[680,194],[703,189],[724,210],[749,199],
      [787,180],[868,180],[868,255],[687,255],[635,224],[516,224]]);
  };
});

const korBanners=wind([
  [5.4,1270,'M1277 462 L1310 462 1310 556 1312 589 1277 589 Z'],
  [3.4,1147,'M1154 520 L1169 521 1169 598 1154 600 Z'],
  [2.2,1190,'M1178 540 L1188 532 1189 593 1178 597 Z'],
  [1.9,1012,'M1019 541 L1025 542 1025 589 1019 588 Z'],
  [1.6,1040,'M1032 543 L1038 542 1039 588 1032 588 Z'],
  // Just the scalloped fringe is free along the taut canopy.
  [2.2,1325,'M1333 514 L1439 501 1438 536 1432 535 1428 529 1422 537 1404 538 1404 530 1394 539 1376 540 1375 534 1366 535 1366 540 1348 542 1345 535 1342 544 1333 545 Z'],
],.73);
function korMarket(c,t) {
  reach(c,t,korBanners,artBounds,
    [[1025,532],[1031,532],[1031,601],[1025,601]],
    [[1170,515],[1178,515],[1178,610],[1170,610]],
    [[1314,456],[1326,456],[1326,599],[1314,599]]);
}

// Glass centers and half sizes, followed by the matching pools of light
// on the wet paving. A lamp and its broken reflection share one intensity.
const korLamps=[
  [843,729,22,15,887,859,29,14],[955,689,10,8,967,816,12,58],
  [1062,678,6,5,1068,755,7,36],[1153,663,6,5,1165,741,8,30],
  [1296,677,4,4],[1346,676,6,6],[1371,566,8,13,1345,848,14,40],
  [1527,523,13,20,1473,838,18,71],[1469,589,8,10],
  [1318,429,2,3],[1174,499,2,2],
];
function korLanterns(c,t) {
  c.save();
  c.globalCompositeOperation='lighter';
  for(const [x,y,w,h,rx,ry,rw,rh] of korLamps) {
    const light=.53+.18*sin(3.7*t+x)+.14*sin(7.6*t+y)+.09*cos(13*t+x);
    glow(c,x,y,w*3.5,h*3.3,'#ff932f',light*.49);
    glow(c,x,y,w*1.35,h*1.26,'#ffe49a',light*.55);
    if(!rx)continue;
    for(let i=-4;i<=4;i++) {
      const spread=.56+.44*noise(i+x);
      glow(c,rx+rw*(noise(i+y)-.5)*.34,ry+i*rh*.23,rw*spread,rh*.18,
        '#ffb755',light*.44*spread*(1-i*i*.045));
    }
  }
  c.restore();
}
const korWelds=[[1053,353,.45,6.3,1.1],[1160,347,.39,7.8,4.6]];

// Register each effect to a feature of its illustration.
const regions=regionalMotion({
    reach,wind,cloudPasses,paintedLayer,fogBank,driftingSmoke,spillway,drawCurrents,stationShip,softSample,bolt,weldingArcs,
  });
const effects = {
  ...landmarkMotion,
  ...regions,
  corsecbase: [...landmarkMotion.corsecbase,corsecFlights,...valleyWind,hangarCrew],
  grandtheater: [theatreDusk,theatreFlights],
  'kor-vella': [korSky,(c,t)=>weldingArcs(c,t,korWelds),korFreight,korMarket,korLanterns],
  crystalfountain: [crystalSpray,...crystalFalls,crystalBasin,beacon(1143,490,84,frost,2.3)],
  agrilat: [swampFlights,...hotSprings],
  drall: [...landmarkMotion.drall,drallFlights,wind(caveBanners,.82),drallRiver],
  nyax: [cultFlights,...cultFalls,cultCreek],
  racingagrilat: [...landmarkMotion.racingagrilat,...trackFalls,...trackMist,trackTraffic],
  coronet: [...landmarkMotion.coronet,capitalFlights],
  tyrena: [...landmarkMotion.tyrena,tyrenaFlights],
  'vreni-island': [vreniFlights,...regions['vreni-island'],(c,t)=>{
    // Keep the surface glints off the docked cruiser, quay and rocks.
    for(const pool of landmarkMotion['vreni-island'])reach(c,t,pool,[
      [1166,765],[1281,786],[1317,768],[1262,735],[1264,698],[1240,676],
      [1250,647],[1276,584],[1410,608],[1514,619],[1576,601],[1586,577],
      [1518,567],[1505,554],[1545,524],[1602,512],[1672,511],[1672,875],[1166,875],
    ],[[1269,693],[1308,664],[1359,653],[1395,687],[1378,709],[1308,705]]);
  }],
  afarathu: [...landmarkMotion.afarathu,...foothillMist,afarathuFlights,
    ...smallFalls,wind(afarathuFlags,.83),mineLights],
  stronghold: [...landmarkMotion.stronghold,(c,t)=>weldingArcs(c,t,fortressWelds),
    strongholdFlights,...fieldGrass],
  hideout: [...landmarkMotion.hideout,hideoutSky,ridgeClouds,hideoutBirds],
  corellia: [water(720,648,430,146,gold), beacon(1342,650,18,fire,3), shipyard, stackSmoke],
  dantooine: [birds(260,215,470),creek,
    grass(699,782,298,79),grass(124,942,405,124,'#663f69','#d9a66e'),grass(1375,658,262,69)],
  dathomir: [...valleyFog, wind(standards), beacon(971,116,81,fire,.75)],
  endor: [beacon(1523,480,110,gold,2.9), beacon(1191,357,54,gold,3.6),
    drift(350,310,605,400,95,-110,7,42,'#fff5b0',2.9,'spark')],
  hoth: [drift(450,60,1230,740,-362,240,3.8,166,'#ffffff',3.7), wreckSmoke,hothSignal],
  kachirho: [water(538,688,446,67,'#fff6d2'), falls(383,534,13,85,'#deffff'), falls(583,393,14,63,'#ffffff')],
  etyyy: [etyyyRipples, drift(707,150,652,316,147,-92,6,67,'#fff2ae',3.4)],
  kkowir: [mist(785,642,954,'#bbdfeb',24), beacon(1018,504,43,gold,1.53), water(1095,682,175,52,gold)],
  rryatt: [trailLights, drift(482,216,781,501,47,-148,9,47,'#c4ffd3',3,'spark'), mist(765,460,516,'#b0ffe4',24,41,-94)],
  lok: [water(755,655,388,40,gold), lokVolcanics, wind(lokPennants),
    plume(611,568,-30,47,10,'#eddbaf',.49),plume(1335,688,-37,71,9,'#fff0c9',.48),
    mist(940,645,755,'#ffdd86',18)],
  mustafar: [...lavaSheets, moltenCurrent, mustafarSmoke,
    drift(621,480,909,405,63,-282,4,78,'#ffbb44',3.6,'spark')],
  naboo: [...nabooFalls, wind(palaceBanners,.58), birds(478,233,425), nabooBirds,
    drift(258,66,606,517,219,385,9,22,'#ffbac4',4.9,'leaf')],
  rori: [ripple(1058,711,93,6.5),water(1126,645,157,87,gold),beacon(1519,66,18,fire,2.2),
    drift(358,450,610,230,91,-63,8,22,'#faff8c',3,'spark')],
  talus: [water(474,556,339,102,'#fffdd8'), birds(446,254,623)],
  yavin4: [yavinSky, ...jungleMist, whiteBirds],
  tansarii: [stationTraffic,beacon(409,645,31,gold,3.3),beacon(445,645,31,gold,3.3),
    beacon(1205,724,27,fire,2.4),beacon(839,396,97,frost,1.45)],
  'death-watch': [...bunkerFalls,bunkerRain,drift(0,0,width,height,-59,456,1.7,230,'#dfecff',1,'rain'),
    beacon(1178,374,75,'#ff2720',2.35),beacon(1175,815,53,'#ff4524',2.35)],
  'sher-kar': [beacon(1055,748,172,fire,1.5),caveLights,drift(854,149,818,513,-125,-222,4,59,gold,3.5,'spark')],
  'droid-factory': [weld(1288,425),falls(534,710,18,127,gold),falls(1387,656,22,109,gold,-6),
    ...factorySmoke,flame(517,390,41)],
  'exar-kun': [...templeVortex,explorersLantern,drift(1142,147,116,219,0,-233,4,60,'#a6e7ff',3,'spark'),
    beacon(1202,443,149,'#75beff',1.63),flame(922,514,18),flame(1482,514,19),water(728,714,454,67,'#a6d9ff')],
  'ig-88': [[454,312],[734,347],[1089,341],[1399,352],[1632,321]]
    .map(([x,y],i)=>beacon(x,y,47,'#ff3020',2.6,-i*.7))
    .concat(arenaSteam,foundryGuard),
  corvette: [corridor],
  'star-destroyer': [docking],
  'tusken-king': [bazaarChimney,ridgeWind,...sandstorm,marketWind,
    drift(717,367,910,298,-229,78,5,68,'#ffda85',1.8),
    drift(583,748,1108,172,-347,56,4,72,'#ffd789',2.1)],
  'axkva-min': [staffRibbons,ritualStandards,...ritualCurrents,spellLight,
    beacon(1137,585,179,'#db81ff',1.6),drift(781,377,625,236,20,-181,5,52,jade,3.3,'spark')],
  aurilia: [hillsideMist,plazaWind,crystalCourt],
  restuss: [...ruinsSmoke,cityStandards,flame(404,540,18),flame(1163,513,16),
    flame(1255,486,13),flame(1312,464,18),water(582,718,369,47,gold),
    drift(286,455,1127,353,-175,-91,7,48,'#ffab53',2.9,'spark')],
  necrosis: [...caveHaze,crystalCave,drift(625,180,614,391,-20,-94,9,45,'#91d9ec',1.55)],
  'hk-47': [belowPlatform,...foundryLava,...volcanicMist,capeWind,droidOptics,
    drift(626,460,1000,421,125,-362,5,78,'#ffac37',4,'spark')],
  'deep-space': [deepSpace,beacon(1340,240,71,'#bbdfff',1.35),
    drift(0,0,640,513,0,0,5,32,'#cadfff',1.1,'spark'),drift(290,530,760,439,214,43,18,20,'#e4d3ff',2.5)],
  'space-gcw': [spaceBattle],
  'ground-gcw': [battlefield],
  bantha: [mist(802,673,866,'#f7c179',13,-360,-86),drift(316,581,1016,125,-252,-97,5,38,gold,2.7)],
  dewback: evaporators,
  krayt: [kraytSand],
  rancor: [ripple(703,695,87,5.3),ripple(1414,711,75,6.1),ripple(1053,679,111,6.4),
    water(801,716,431,54,'#ffc493'),water(874,796,222,60,'#ff8153'),mist(520,554,399,'#bacf97',23)],
  acklay: [acklayPool,drift(469,448,85,99,71,123,1.7,27,'#ffffff',2.3),
    drift(805,548,141,65,55,86,1.2,36,'#e9fcff',2.2),drift(1275,492,89,79,54,96,1.5,22,'#ffffff',2)],
  kimogila: [mist(925,204,800,'#ffcf30',21,-294,-51),plume(1424,704,162,131,19,'#f6d9af')],
};


// GCW's battle_spawner pairs a Nebulon-B with an Imperial Lancer.
// At this distance a ~14 m X-wing spans about 24 px. Keep the escorts in
// formation at that scale even when their passes cross the foreground.
const frigates = [
  ['nebulon', 7,193,838],
  ['lancer',  940,106,705],
];
const wings = [
  // model, seconds per pass, initial phase, Y at entry, Y at exit, size
  ['tie',   18,.34,329, 84,13],
  ['xwing', 21,.44,329,119,17],
  ['tie',   17,.52,133,496,14],
  ['xwing', 20,.66,832,464,24],
  ['tie',   14,.27,468,752,19],
  ['xwing', 15,.28,661,394,28],
];

// Two staggered flashes, a bolt, then a short burst at the opposing hull.
function salvo(c,t,start,end,color,period,offset) {
  const [x,y]=start, dx=end[0]-x, dy=end[1]-y;
  const age=cycle((t+offset)/period)*period;
  for(const delay of [0,.13]) {
    const u=(age-delay)/.53;
    if(u<0 || u>1)continue;
    glow(c,x,y,28,24,color,.72*(1-u)**6);
    const px=x+u*dx, py=y+u*dy, k=Math.min(.16,1-u);
    line(c,px,py,k*dx,k*dy,color,.16,9);
    line(c,px,py,k*dx,k*dy,color,.96,2.3);
    line(c,px,py,k*dx,k*dy,'#fff7db',.82,.86);
  }
  const u=(age-.53)/.84;
  if(u<0 || u>1)return;
  const [ex,ey]=end;
  const flash=(1-u)**3;
  glow(c,ex,ey,62+38*u,55+24*u,'#ff8522',flash);
  glow(c,ex,ey,28,23,'#fff5bd',flash);
  glow(c,ex,ey,103,3,'#ffbb64',flash);
  for(let j=1;j<=16;j++){
    const a=6.28*noise(j), dist=9+89*noise(2*j+64);
    const vx=cos(a)*dist,vy=sin(a)*dist*.8;
    line(c,ex+vx*u,ey+vy*u,vx*.08,vy*.08,'#ffd28b',(1-u)**2,1.3);
  }
}

function flight(c,t,ships,[id,period,phase,y0,y1,size]) {
  const fighter=ships[id];
  if(!fighter?.naturalWidth)return;
  const rebel=id==='xwing', dir=rebel?1:-1;
  const u=cycle(phase+t/period), angle=2*PI*(u+phase);
  const x=836+dir*2060*(u-.5), y=y0+(y1-y0)*u+62*sin(angle);
  const bank=Math.atan((y1-y0+124*PI*cos(angle))/(2060*dir));
  for(const [lag,spread] of [[0,0],[1.72,-1.12],[2.65,1.46]]) {
    const px=x-lag*dir*size,py=y+spread*size+5*sin(angle+lag);
    c.save();
    c.translate(px,py);
    c.rotate(bank+(rebel ? .32:.27)+.12*sin(angle+spread));
    c.globalAlpha=1;
    if(!rebel)glow(c,0,0,size*.92,size*.74,'#72cafa',.17);
    c.globalAlpha=1;
    c.drawImage(fighter,-size/2,-size/2,size,size);
    if(rebel) {
      c.globalCompositeOperation='lighter';
      glow(c,-.27*size,.09*size,size*.24,size*.14,'#ff3659',.69);
      glow(c,-.28*size,.1*size,size*.1,size*.08,'#ffe6ed',.84);
    } else {
      glow(c,-size*.04,0,size*.09,size*.09,'#a8dbff',.67);
    }
    c.restore();
  }
  const shot=cycle(t/3.8+phase*4);
  if(shot<.13) {
    const dx=dir*shot*1790, dy=dx*Math.tan(bank);
    const color=rebel?'#ff4a39':'#92ff69';
    line(c,x+dx,y+dy,dir*24,dir*24*Math.tan(bank),color,.85,1.3);
  }
}

export function spaceBattle(c,t,ships) {
  c.save();
  c.imageSmoothingQuality='high';
  // Distant patrols pass behind both ships. The near patrols cross in front.
  for(let i=0;i<3;i++)flight(c,t,ships,wings[i]);
  const points={};
  for(const [id,left,top,size] of frigates) {
    if(!ships[id]?.naturalWidth)continue;
    const rebel=id==='nebulon', drift=sin(.12*t)*(rebel ? 7:-7);
    const x=left+drift,y=top+sin(.19*t)*(rebel ? -3:4);
    c.save();
    c.translate(x,y);
    c.scale(size/1024,size/1024);
    c.globalAlpha=1;
    c.drawImage(ships[id],0,0,1024,640);
    c.globalCompositeOperation='lighter';
    if(rebel) {
      for(const [ex,ey] of [[64,360],[84,375],[124,390],[145,401],[90,444],[125,460],[104,493]]) {
        glow(c,ex+4,ey,32,45,'#158bff',.57);
        glow(c,ex+4,ey,10,16,'#8beeff',.95);
        glow(c,ex+4,ey,5,12,'#edfaff',.96);
      }
      glow(c,806,193,128,50,'#ffac63',.22);
      points.red=[x+667,y+176];
      points.port=[x+527,y+207];
    } else {
      glow(c,952,222,64,95,'#39aaff',.36);
      glow(c,825,143,150,47,'#ffac63',.2);
      points.green=[x+125,y+244];
      points.bow=[x+197,y+226];
    }
    c.restore();
  }
  if(points.red && points.green) {
    c.globalCompositeOperation='lighter';
    salvo(c,t,points.red,points.bow,'#ff4025',4.6,.24);
    salvo(c,t,points.green,points.port,'#8aff58',5.3,.69);
    salvo(c,t,points.bow,points.red,'#87ff68',6.1,3.22);
    // A second battery sweeps across the narrow connecting spar.
    salvo(c,t,[points.green[0]+152,points.green[1]-34],
      [points.port[0]-183,points.port[1]+64],'#84ff68',7.8,.20);
  }
  c.restore();
  for(let i=3;i<wings.length;i++)flight(c,t,ships,wings[i]);
}

// The inset ceiling, apertures and rim in the projected Destroyer mesh.
// As a transport rises through the bay the far lip occludes its bow first.
function docking(c,t,ships) {
  if (!ships.destroyer?.naturalWidth || !ships.orbit?.naturalWidth) return;
  c.globalAlpha=1;
  c.drawImage(ships.orbit,0,0,width,height);
  c.drawImage(ships.destroyer,0,0,width,height);
  const cycleTime=17;
  const turn=Math.floor(t/cycleTime);
  const phase=cycle(t/cycleTime);
  const order=turn%2 ? ['vt49','yt1300'] : ['yt1300','vt49'];
  const id=order.find(name=>ships[name]?.naturalWidth);
  const pulse=.75+.07*sin(2*t);
  c.save();
  c.globalCompositeOperation='lighter';
  glow(c,779,451,139,66,'#4aabff',.32);
  for(let i=0;i<6;i++){
    const x=729+18*i;
    glow(c,x,456+i*.55,18,9,'#62caff',.48);
    glow(c,x,456+i*.55,4.6,2.7,'#e5ffff',pulse);
  }
  for(const [x,y] of [[1244,154],[1129,246],[550,338],[847,308],[1498,238]]){
    glow(c,x,y,9,6,'#93dfff',.44);
    glow(c,x,y,2,2,'#ffffff',.84);
  }
  c.restore();
  if (!id || phase>.905) return;
  // Perspective makes the approach decelerate as it recedes. The final
  // few metres are vertical, into the hangar rather than across the hull.
  const u=phase/.905;
  const f=u*3.1/(1+2.1*u);
  const side=id==='yt1300'?-1:1;
  const x=782+side*355*(1-f)**1.55;
  const y=1175-728*f-37*u**6;
  const size=22+330*(1-f)**1.35;
  c.save();
  c.beginPath();
  c.moveTo(0,406);c.lineTo(733,406);c.lineTo(845,416);c.lineTo(width,416);
  c.lineTo(width,height);c.lineTo(0,height);c.closePath();c.clip();
  c.translate(x,y);
  c.rotate(-side*.62*(1-f)**.48);
  c.scale(size/512,size/512);
  c.drawImage(ships[id],-256,-256);
  c.globalCompositeOperation='lighter';
  if(id==='yt1300') {
    for(let i=-3;i<=3;i++)glow(c,i*37,207-i*i*4.7,48,20,'#75e1ff',.92);
  } else {
    for(const x of [-178,178])glow(c,x,195,35,21,'#71bfff',.96);
  }
  c.restore();
}

// Trace the foreground up to the trench. The right rifle fires from
// behind the left Rebel, but in front of the field and its drifting dust.
const nearRebel=[
  [785,720],[785,629],[789,620],[804,618],[805,613],[815,612],[817,621],
  [859,626],[886,630],[885,613],[889,606],[898,604],[915,607],[935,605],
  [961,610],[969,615],[970,625],[966,633],[958,635],[977,640],[988,652],
  [1006,655],[1001,634],[996,628],[1001,612],[992,604],[991,596],
  [973,591],[970,586],[973,552],[977,548],[989,544],[1007,534],[1017,526],
  [1036,517],[1053,512],[1068,510],[1086,512],[1105,516],[1124,524],
  [1134,531],[1136,537],[1153,542],[1157,551],[1159,580],[1155,585],
  [1141,590],[1141,596],[1153,606],[1154,615],[1189,619],[1199,624],
  [1205,643],[1225,647],[1235,655],[1237,664],[1249,678],[1277,720],
];
const farRebel=[
  [1285,720],[1286,634],[1291,627],[1302,627],[1304,621],[1311,620],
  [1314,628],[1376,637],[1375,624],[1380,618],[1408,621],[1418,620],
  [1441,626],[1447,630],[1447,641],[1440,645],[1461,659],[1470,662],
  [1462,646],[1466,632],[1459,617],[1443,611],[1441,604],[1444,579],
  [1467,571],[1480,561],[1495,555],[1518,550],[1536,551],[1554,555],
  [1573,564],[1575,570],[1590,575],[1594,605],[1580,616],[1589,627],
  [1591,636],[1620,640],[1627,650],[1641,653],[1659,677],[1671,687],[1671,720],
];

const nearShot=bolt(787,629,518,528,3.3,.25);
const farShot=bolt(1286,635,674,537,4.1,2.6,.91);
const groundFire=[
  bolt(532,533,741,695,3.6,2.2,.8),
  bolt(662,537,1017,615,4.7,3.95,.77),
];
// Keep the gun and cockpit registered to the lead walker's 512px render.
const leadWalker=['atat',969,136,490,1];
const [,gunX,gunY,walkerSize]=leadWalker;
const walkerFire=bolt(gunX+29*walkerSize/512,gunY+186*walkerSize/512,612,447,6.6,3.8,1.25);
const groundUnits=[
  // Draw back to front. Leave a gap between the transports for the scout.
  ['atat',1430,299,250,.83],['atst',1395,386,147,.96],
  ['atst',796,307,242,.99],leadWalker,
  ['imperial',805,488,73,.97],
];
const bunkerBlast=[
  beacon(614,447,94,gold,2.6),
  flame(611,454,29),
  drift(603,402,57,36,45,-113,1.6,27,'#ffb646',2.3,'spark'),
];

// Wind carries the low dust and the blast smoke toward the sun. The
// high, older column drifts more slowly behind the dish and tree canopy.
const battleSmoke=[
  smokeVent(507,289,[[0,0,23],[39,21,45],[96,92,59],[142,159,68],
    [197,240,73],[263,319,91],[350,435,112]],32,'battleSoot',
    [[391,105],[529,76],[588,67],[586,118],[635,105],[699,153],[729,118],
     [776,110],[807,33],[913,65],[979,29],[1043,0],[1092,0],[920,240],
     [614,377],[573,369],[557,330],[526,299],[495,282],[453,273],[394,292]]),
  smokeVent(613,443,[[0,0,7],[34,11,17],[68,28,26],[99,31,37],
    [132,54,30],[169,112,37]],6.6,'battleSoot'),
  smokeVent(617,430,[[0,0,11],[49,33,28],[96,59,43],[148,86,40],
    [190,119,57],[255,153,51],[310,204,60],[373,230,48],[429,247,44]],17,'blastTrail'),
  smokeVent(689,390,[[0,0,15],[42,7,31],[79,37,47],[122,93,59],
    [174,124,69],[225,206,48]],13,'battleSoot'),
  driftingSmoke(202,502,[[0,0,12],[122,0,26],[247,-15,23],[368,-24,13],
    [608,-26,16]],37,'fieldDust'),
  driftingSmoke(694,535,[[0,0,9],[169,12,21],[301,49,36],[472,94,42],
    [659,123,34]],31,'fieldDust'),
  driftingSmoke(977,540,[[0,0,11],[218,31,23],[388,54,29],[542,71,32],
    [692,119,56],[838,151,39]],35,'fieldDust'),
];
// Wisps pass the legs at different depths, leaving breaks at the feet.
const battleDust=[
  driftingSmoke(738,549,[[0,0,9],[130,17,15],[224,29,24],[376,64,15],
    [504,98,21]],14,'fieldDust'),
  driftingSmoke(1032,544,[[0,0,8],[142,17,23],[238,24,14],[353,43,28],
    [502,70,20],[697,136,36]],19,'fieldDust'),
  driftingSmoke(1304,548,[[0,0,6],[103,13,13],[212,20,17],[327,46,15],
    [461,78,26]],12,'fieldDust'),
  driftingSmoke(1077,562,[[0,0,5],[128,13,9],[268,12,13],[386,25,9],
    [510,47,12]],10,'fieldDust'),
];

// Projected sole centres in each 512px view, far foot then near foot.
const walkerFeet={
  atat:[[195,452],[276,456],[363,443],[444,448]],
  atst:[[195,482],[339,486]],
};
function drawGroundUnits(c,models) {
  c.save();
  for(const [id,x,y,w,alpha] of groundUnits) {
    const image=models[id];
    if(!image?.naturalWidth)continue;
    if(Object.hasOwn(walkerFeet,id)) {
      c.save();
      c.translate(x,y);
      c.scale(w/512,w/512);
      if(id==='atat')glow(c,322,450,239,27,'#352119',.58);
      else glow(c,268,483,203,23,'#352119',.56);
      for(const [fx,fy] of walkerFeet[id]) {
        glow(c,fx+17,fy+2,92,12,'#392215',.67);
        glow(c,fx,fy,58,6,'#21160e',.98);
      }
      c.restore();
    } else {
      glow(c,x+w*.55,y+w*.92,w*.27,w*.053,'#301908',.62);
    }
    c.globalAlpha=alpha;
    c.drawImage(image,x,y,w,w);
  }
  if(models.atat?.naturalWidth) {
    c.globalCompositeOperation='lighter';
    c.translate(gunX,gunY);
    c.scale(walkerSize/512,walkerSize/512);
    glow(c,65,155,109,88,'#ff9a36',.39);
    glow(c,65,159,11,2,'#ff4421',.68);
  }
  c.restore();
}

function battlefield(c,t,models,still=false) {
  reach(c,t,()=>{
    if(!still)for(const draw of battleSmoke)draw(c,t);
    drawGroundUnits(c,models);
    if(still)return;
    for(const draw of battleDust)draw(c,t);
    for(const draw of bunkerBlast)draw(c,t);
    for(const shot of groundFire)shot(c,t);
    if(models.atat?.naturalWidth)walkerFire(c,t);
  },artBounds,nearRebel,farRebel);
  if(still)return;
  reach(c,t,farShot,artBounds,nearRebel);
  nearShot(c,t);
}

export function animatePainting(canvas,key,source = (id,crewId) =>
  id==='survey' ? '/splashes/'+crewId+'.png' : id==='orbit' ? '/splashes/orbit.jpg' : '/fighters/'+id+'.png',crew) {
  const layers = Object.hasOwn(effects,key) ? effects[key] : [];
  const transport = Object.hasOwn(departures,key) && departures[key];
  const c = canvas.getContext('2d');
  if (!c) return () => {};
  canvas.width = width;
  canvas.height = height;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const ships = {};
  let time = 0, frame, last;
  function paint() {
    c.globalAlpha = 1;
    c.clearRect(0,0,width,height);
    if (reduce.matches) {
      if (key==='corvette') corridor(c,0,ships,true);
      if (key==='deep-space') deepSpace(c,0,ships);
      if (key==='space-gcw') spaceBattle(c,0,ships);
      if (key==='star-destroyer') docking(c,0,ships);
      if (key==='ground-gcw') battlefield(c,0,ships,true);
      if (key==='ig-88') foundryGuard(c,0,ships);
      return;
    }
    for (const layer of layers) layer(c,time,ships);
    if (transport) transport(c,time,ships);
  }
  const models = {
    'deep-space': ['cr90','xwing','tie'],
    'space-gcw': ['nebulon','lancer','xwing','tie'],
    'star-destroyer': ['destroyer','yt1300','vt49','orbit'],
    'ground-gcw': ['atat','atst','imperial'],
    'ig-88': ['ig88','droideka'],
  };
  if(key==='corvette') {
    ships.crewId=boardingIds[crew ?? (nextCrew++ % boardingIds.length)];
    models.corvette=Object.hasOwn(surveyScanners,ships.crewId) ? ['boarding','survey'] : ['boarding-2'];
  }
  const ids=transport ? ['yt1300'] : Object.hasOwn(models,key) ? models[key] : [];
  function load(id) {
    const img = ships[id] = new Image();
    img.onload = () => { if (!document.hidden) paint(); };
    if(id==='boarding-2')img.onerror=()=>{
      ships.crewId=boardingIds[0];
      load('survey');
    };
    img.src = id==='survey' ? source(id,ships.crewId) : source(id);
  }
  ids.forEach(load);
  function tick(now) {
    if (last !== undefined) time += Math.min(.08, (now-last)/1000);
    last = now;
    paint();
    frame = requestAnimationFrame(tick);
  }
  function sync() {
    cancelAnimationFrame(frame);
    last = undefined;
    if (!document.hidden && !reduce.matches) frame = requestAnimationFrame(tick);
    else paint();
  }
  document.addEventListener('visibilitychange',sync);
  reduce.addEventListener('change',sync);
  sync();
  return () => {
    cancelAnimationFrame(frame);
    for (const [id,img] of Object.entries(ships)) {
      if(id!=='crewId')img.onload=img.onerror=null;
    }
    document.removeEventListener('visibilitychange',sync);
    reduce.removeEventListener('change',sync);
  };
}
