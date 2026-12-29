import {
  width, height, cycle, noise, glow, line, mist, water, ripple, falls,
  birds, grass, flame, eruption,
} from './splash-scenery.js';

// Anchor sheet for the landmarks. Each thumbnail measures 256 x 144.
// Convert to the full canvas here so line weights, falling speeds and
// wind direction are consistent with the planet scenes.
const X=width/256, Y=height/144;
const pool=(x,y,w,h,col)=>water(x*X,y*Y,w*X,h*Y,col);
const drop=(x,y,w,h,dx=0)=>falls(x*X,y*Y,w*X,h*Y,undefined,dx*X);
const fog=(x,y,w,col='#c9deed')=>mist(x*X,y*Y,w*X,col,23,253,-36);
const flock=(x,y,w)=>birds(x*X,y*Y,w*X);

export const landmarkMotion={
  // Corellia
  hideout:[drop(142,95,4,20,-5),fog(95,69,75)],
  corsecbase:[flock(64,32,71)],
  // The theatre, fountain and swamp use painting-specific effects in splash-motion.
  drall:[flock(46,25,84)],
  stronghold:[flock(46,25,84),fog(85,78,96)],
  afarathu:[flock(69,29,65)],
  racingagrilat:[pool(119,126,38,8)],
  coronet:[flock(66,28,109),pool(223,121,27,9)],
  tyrena:[fog(102,84,73),flock(34,19,101)],
  'vreni-island':[pool(179,104,71,22),pool(200,79,41,18)],
};

// Keep these registrations in the same module as the first landmarks.
// The renderer supplies its compositors so neither module imports the other.
export function regionalMotion({
  reach,wind,cloudPasses,paintedLayer,fogBank,driftingSmoke,spillway,drawCurrents,stationShip,softSample,bolt,weldingArcs,
}) {
  const points=xy=>Array.from({length:xy.length/2},(_,i)=>[xy[2*i]*X,xy[2*i+1]*Y]);
  const path=xy=>'M'+points(xy).map(p=>p.map(Math.round).join(' ')).join(' L')+' Z';

  function sky(x,y,w,h) {
    const route=[Math.round(x*X),Math.round(y*Y),Math.round(w*X),Math.round(h*Y),
      Math.min(38,w*1.1),-3,17+x%5];
    return paintedLayer(image=>cloudPasses(image,[route]));
  }
  const field=(x,y,w,h)=>grass(x*X,y*Y,w*X,h*Y,'#a47a54','#ffe0a3');
  const green=(x,y,w,h)=>grass(x*X,y*Y,w*X,h*Y,'#66702f','#e5cc75');
  const marsh=(x,y,w,h)=>grass(x*X,y*Y,w*X,h*Y,'#5c4733','#cca365');

  // Keep the windward end fixed. A canopy has a second knot at its far end.
  function banner(x,y,w,h) {
    return wind([[Math.min(3,h*.14,w*.52),Math.round((x-1)*X),
      path([x,y,x+w,y,x+w*.94,y+h,x+w*.51,y+h*.89,x+.06*w,y+h])]],.66+x%6*.026);
  }
  function swag(x,y,u,v,sag,h) {
    const a=(x+u)/2,b=(y+v)/2+sag;
    return wind([[Math.min(3,(u-x)*.11,h*.46),Math.max(0,Math.round((Math.min(y,v)-1)*Y)),
      path([x,y,a,b,u,v,u-.13*(u-x),v*.75+y*.25+sag+h*.6,a,b+h,
        x+.22*(u-x),y*.75+v*.25+sag+h*.7]),1,true]],.71+x%7*.022);
  }
  function pennant(x,y,w,dy,h) {
    return wind([[Math.min(5,w*.2),Math.round((y-1)*Y),
      path([x,y,x+w*.6,y+dy*.5,x+w,y+dy,x+w*.77,y+dy+h*.4,x+w,y+dy+h,x,y+h]),1]],.86);
  }

  // Supply all banks west to east. The noise field follows the wind,
  // accelerating toward the foreground, with a different depth for each band.
  function bank(kind,east,base) {
    return (x,y,u,v,r)=>{
      const mid=(y+v)/2;
      const route=[[x*X,y*Y,r*Y*.43],[(x*.68+u*.32)*X,(y*.4+mid*.6-r*.27)*Y,r*Y],
        [(x*.33+u*.67)*X,(v*.34+mid*.66+r*.21)*Y,r*Y*.81],[u*X,v*Y,r*Y*.36]];
      return fogBank(east?route:route.reverse(),base+mid*.049,kind);
    };
  }
  const mistAt=bank('riverMist',false,3.7),haze=bank('fog',false,4.3);
  const spray=bank('bogMist',false,4.2),distantMist=bank('shadeMist',false,2);
  const dust=bank('fieldDust',true,4),sandAt=bank('duneSand',true,9);

  function column(x,y,dx,h,kind) {
    const size=h*(kind==='soot'?.17:.139)*Y;
    return driftingSmoke(x*X,y*Y,[[0,0,Math.max(1.7,size*.24)],
      [h*Y*.26,dx*X*.15,size*.55],[h*Y*.57,dx*X*.44,size],
      [h*Y,dx*X,size*1.34]],Math.max(8,h*.65+8-y*.054),kind);
  }
  // Diffuse thermal vents rise from a broad hot surface. Their vapor
  // disperses much sooner than the concentrated jets from stacks.
  const vapor=(x,y,dx,h)=>driftingSmoke(x*X,y*Y,[
    [0,0,h*1.04],[h*Y*.35,dx*X*.13,h*1.55],
    [h*Y*.62,dx*X*.56,h*1.85],[h*Y,dx*X,h*2.32],
  ],9+h*.51,'paleAsh');
  const steam=(x,y,dx,h)=>column(x,y,dx,h,'springSteam');
  const ash=(x,y,dx,h)=>column(x,y,dx,h,'soot');

  // Pin light to the emitter in source pixels. A one-unit shift on the
  // thumbnail grid is enough to move a glow off a small lantern entirely.
  function illumination(color,radius,flicker=false) {
    return (...xy)=>(c,t)=>{
      for(let i=0;i<xy.length;i+=2) {
        const x=xy[i],y=xy[i+1];
        const pulse=flicker
          ?.43+.14*Math.sin(t*4.1+x)+.09*Math.sin(t*9.1+y)+.06*Math.sin(t*14.2-x)
          :.34+.23*Math.sin(t*1.87+xy[0]);
        glow(c,x,y,radius,radius,color,pulse);
        glow(c,x,y,radius*.22,radius*.24,flicker?'#fff4c6':color,pulse*.82);
      }
    };
  }
  const fixtures=illumination('#ffbd57',11,true),lanterns=illumination('#ffc466',23,true);
  const coals=illumination('#ff6523',24),signals=illumination('#ff3019',9);
  const blue=illumination('#76efff',22),magic=illumination('#bdf97a',34);
  const crystals=illumination('#b7a5ff',32),ice=illumination('#b4eaff',19);

  // Footprints follow the open channels, including the ends of each glint.
  function surface(color,rate) {
    return (...xy)=>{
      const edge=points(xy),xx=edge.map(p=>p[0]),yy=edge.map(p=>p[1]);
      const x=Math.min(...xx),y=Math.min(...yy),w=Math.max(...xx)-x,h=Math.max(...yy)-y;
      const draw=water(x,y,w,h,color,rate*(.45+y/height*.5));
      return (c,t)=>reach(c,t+x*.013,draw,edge);
    };
  }
  const lake=surface('#ffefd1',.91),brine=surface('#ffdc68',.54);
  const ring=(x,y,r)=>ripple(x*X,y*Y,r*X,3.7+x%4*.4);
  function sheet(x,y,dx,h,w,lava) {
    const x0=x*X,y0=y*Y,x1=(x+dx)*X,y1=(y+h)*Y;
    const track=side=>[x0+side*w*X*.38,y0,x0+dx*X*.68+side*w*X*.43,y0+h*Y*.24,
      x1+side*w*X*.5,y1];
    const left=track(-1),right=track(1);
    const edge=[[left[0],y0],[right[0],y0],[right[2],right[3]],[right[4],y1],
      [left[4],y1],[left[2],left[3]]];
    const speed=(lava?10:17)+Math.min(22,w*1.35+y*.079);
    return spillway(left,right,edge,Math.round(13+w*5),{
      seconds:Math.max(lava?3:1.6,h*Y/speed),width:lava?1.86:1.12,
      highlight:lava?'#fff078':'#fffefa',shade:lava?'#ff9527':'#bedbf2',
    });
  }
  const cascade=(x,y,dx,h,w)=>sheet(x,y,dx,h,w,false);
  const molten=(x,y,dx,h,w)=>sheet(x,y,dx,h,w,true);
  function current(x,y,bx,by,u,v,w) {
    const channel=[[x*X,y*Y,bx*X,by*Y,u*X,v*Y,w*Y]];
    return (c,t)=>{
      c.save();
      drawCurrents(c,t*.32+x,channel);
      c.restore();
    };
  }
  function volcano(x,y,r,dx) {
    const draw=eruption(x*X,y*Y,r*X,dx*X);
    return (c,t)=>draw(c,t*.38);
  }

  function fountain(x,y,h) {
    return (c,t)=>{
      for(let i=0;i<90;i++) {
        const u=cycle(t/(2.12+noise(i)*.6)+noise(71+i));
        const a=noise(51+i)-.5;
        const rise=h*Y*(.62+.38*noise(121+i));
        line(c,x*X+a*(7+43*u),y*Y-4*u*(1-u)*rise,a,6*(2*u-1),
          '#fffbe6',.59*Math.sin(Math.PI*u),1.4);
      }
    };
  }

  // Flights use native pixel contours, as even one guide unit can cover
  // an entire fighter. Each flight starts on its painted silhouette.
  // Replace the hull and any baked trail only once per source image.
  function traffic(samples,routes) {
    return paintedLayer(image=>{
      const patches=samples.map(([x,y,w,h,sx,sy,rx=w,ry=h,core=.79])=>
        [softSample(image,sx,sy,rx,ry,core),x-w,y-h,2*w,2*h]);
      const lanes=routes.map(([x,y,left,right,seconds,slope,hull,view,hold,engines=[],exhaust])=>{
        const depth=.18;
        const start=(x-left)/(right-left);
        const phase=start/(1+depth*(1-start));
        const fly=stationShip(image,{x,y,left,right,seconds,slope,depth,hull,engines,exhaust,
          view:view??[[0,0],[width,0],[width,height],[0,height]]});
        // Station-keeping capital ships stay opaque. Their long, shallow
        // circuit never takes the bow beyond the open portion of the sky.
        if(hold) {
          const distance=hold/Math.abs(right-left);
          return (c,t)=>{
            c.globalAlpha=1;
            fly(c,seconds*distance*Math.sin(t*2*Math.PI/seconds));
          };
        }
        return (c,t)=>{
          // The ends of open lanes dissolve into the distant haze.
          const u=cycle(t/seconds+phase);
          const v=Math.min(1,Math.min(u,1-u)*6);
          c.globalAlpha=v*v*(3-2*v);
          fly(c,t);
        };
      });
      return (c,t)=>{
        for(const patch of patches)c.drawImage(...patch);
        for(const run of lanes)run(c,t);
      };
    });
  }
  // Cranes and landing struts keep these vessels on the ground.
  const dockWork=joints=>(c,t)=>weldingArcs(c,t,joints);
  const vreniDock=dockWork([[1369,518,.48,5.2,.73],[1470,528,.4,6.7,3.4]]);
  const guerfelDocks=dockWork([[552,483,.3,5.6,.66],[1532,480,.54,5.1,2.93],[1499,470,.45,6.3,1.02]]);

  // A boat and its wake need to leave the same place at the same time.
  // Restore the original waterline first. The reflection is drawn from
  // the moving hull and shortened where the lake is viewed edge-on.
  function crossings(samples,routes) {
    return paintedLayer(image=>{
      const patches=samples.map(([x,y,w,h,sx,sy,rx=w,ry=h])=>
        [softSample(image,sx,sy,rx,ry,.82),x-w,y-h,2*w,2*h]);
      const boats=routes.map(([x,y,start,end,seconds,slope,beam,wake,path])=>{
        const hull=new Path2D(path);
        const direction=Math.sign(end-start);
        const phase=(x-start)/(end-start);
        const drawHull=c=>{
          c.save();
          c.clip(hull);
          c.drawImage(image,0,0);
          c.restore();
        };
        return (c,t)=>{
          const u=cycle(t/seconds+phase),dx=start+u*(end-start)-x;
          const v=Math.min(1,Math.min(u,1-u)*7),opacity=v*v*(3-2*v);
          const bob=Math.sin(2*t+x)*Math.min(.72,beam*.015);
          c.save();
          c.translate(dx,slope*dx+bob);
          c.save();
          c.translate(0,y);
          c.scale(1,-.54);
          c.translate(Math.sin(t*3+y)*.9,-y);
          c.globalAlpha=.36*opacity;
          drawHull(c);
          c.restore();
          // Two broken, tapering lines of foam diverge behind the stern.
          for(let i=0;i<58;i++) {
            const a=cycle(noise(i+43)+t*.43);
            const s=i%2?1:-1;
            const px=x-direction*(beam*.56+wake*a);
            const py=y+s*(.6+a*beam*.059)+(noise(i+9)-.5)*1.7;
            line(c,px,py,-direction*(1+noise(i)*beam*.13),s*.43,
              '#e7f6fc',opacity*(1-a)*(.24+.34*noise(i)),.7+noise(7+i)*.72);
          }
          c.globalAlpha=opacity;
          drawHull(c);
          c.restore();
        };
      });
      return (c,t)=>{
        for(const patch of patches)c.drawImage(...patch);
        for(const sail of boats)sail(c,t);
      };
    });
  }
  const lakeFerries=crossings([
    [832,622,76,22,737,620,30,18],[842,637,77,11,972,651,53,9],
    [748,634,50,7,738,620,24,6],[815,650,58,15,937,654,42,15],
    [779,629,20,12,739,620,20,7],[886,611,16,12,925,611],
    [921,637,55,6,942,647,47,5],
    [1089,611,52,14,1005,610,48,12],[1092,620,51,8,1007,620,44,8],
  ],[
    [1089,618,1156,751,38,.005,73,36,
      'M1049 607L1059 613 1072 613 1072 608 1065 606 1088 601 1112 607 1102 608 1105 613 1128 611 1123 617 1085 618 1055 615Z'],
    [830,635,732,1127,29,-.005,112,60,
      'M771 621L781 628 799 629 811 622 810 616 793 615 809 610 872 607 855 615 847 615 848 623 871 621 889 613 880 626 865 635 802 635 779 631Z'],
  ]);
  const baySpeeders=crossings([
    [1493,414,54,16,1493,387,51,14],[1499,426,48,12,1504,444,48,9],
    [1421,409,71,10,1419,427,70,10],[1359,400,43,8,1354,413,39,6],
    [1468,419,35,8,1468,435,34,7],[1253,339,24,6,1253,351,27,6],
    [1494,333,27,7,1494,343,25,5],
  ],[
    [1494,418,1280,1748,15,.092,75,146,
      'M1454 407L1486 411 1491 406 1473 401 1500 404 1511 410 1534 417 1521 419 1472 416 1473 413 1454 411Z'],
    [1256,340,1208,1667,36,.022,21,35,'M1245 336L1253 336 1269 340 1250 340Z'],
    [1494,332,1590,1200,43,-.008,21,23,'M1482 332L1497 329 1504 330 1505 333Z'],
  ]);
  const retreatSail=crossings([
    [1605,355,29,28,1644,351,23,25],[1607,380,29,20,1642,383,21,21],
    [1600,362,42,6,1615,321,42,6],
  ],[
    [1606,364,1708,1494,46,-.018,34,22,
      'M1586 360L1602 360 1613 334 1611 358 1623 360 1619 365 1591 363Z'],
  ]);
  const riverFerry=crossings([
    [1428,552,42,13,1428,572,39,10],[1419,555,54,6,1432,567,52,5],
  ],[
    [1428,555,1348,1723,33,.006,56,42,
      'M1400 545L1407 550 1415 548 1424 549 1440 550 1444 543 1450 550 1457 548 1452 555 1407 554Z'],
  ]);
  const theedBoats=crossings([
    [644,496,42,10,644,516,45,9],[691,500,38,5,690,510,38,5],
    [1027,545,48,15,1027,523,48,13],[1024,555,45,8,1028,568,44,7],
    [1094,555,57,11,1094,538,56,10],[1171,566,57,11,1171,549,57,10],
    [1240,575,54,9,1237,557,54,9],
  ],[
    [641,500,914,407,33,.022,60,46,
      'M610 496L631 491 652 489 657 493 671 494 670 499 627 499Z'],
    [1027,551,1246,528,30,.045,67,145,
      'M993 540L1010 541 1036 536 1050 545 1062 543 1057 551 999 546Z'],
  ]);

  // Bela Vistal. The shuttle left a long, curved condensation trail
  // on the source painting. Sample narrow strips of the neighboring sky
  // once, then let the engines carry their own exhaust along the flight.
  const vistaFlight=traffic([
    [554,145,49,19,557,107,48,18],
    [524,150,24,12,525,118],[496,156,25,12,496,131],
    [468,164,25,12,469,139],[446,172,20,12,446,149],
    [430,179,18,12,425,151],[419,188,15,15,400,180,10,13],
    [419,197,15,13,400,201,10,11],[434,207,18,12,434,227,14,9],
    [453,216,20,12,460,194,15,8],[477,222,21,12,483,200,17,8],
    [505,229,24,10,510,211,21,7],[533,235,23,9,539,219,19,6],
  ],[
    [554,145,345,1500,25,-.095,
      'M520 151L529 144 534 136 546 133 555 134 559 136 570 138 589 141 588 144 550 151 544 154 522 155Z',
      undefined,0,[[521,151,1.76]]],
  ]);
  // Doaba Guerfel. The two inbound flights are behind the spire and
  // the lower observation decks. The ships on the pads stay in dock.
  const guerfelFlights=traffic([
    [1536,217,93,40,1518,272,84,22],[1496,236,37,15,1498,267,36,11],
    [820,427,40,14,820,396],[807,433,23,8,805,413,23,6],
  ],[
    [1536,217,1810,456,34,-.022,
      'M1467 232L1479 227 1487 211 1495 207 1539 191 1557 189 1562 193 1588 194 1605 207 1606 212 1592 215 1589 224 1564 228 1561 232 1525 243 1500 245 1491 241 1499 239 1468 235Z',
      [[412,108],[1672,108],[1672,277],[1386,277],[1381,165],[1379,131],
       [1343,125],[1343,108],[1283,108],[1277,239],[1264,236],[1263,218],
       [1261,236],[1257,236],[1256,182],[1254,237],[1249,237],[1248,221],
       [1246,239],[1244,250],[1224,254],[1200,259],[1198,213],[1196,260],
       [1192,261],[1191,242],[1190,262],[1163,272],[1151,288],[412,288]],
       0,[[1571,217,1.4],[1584,219,1.4]],'#ffa762'],
    [820,427,987,261,31,.08,
      'M791 430L799 427 801 422 821 417 832 417 838 421 848 422 848 430 840 432 816 436 791 434Z',
      [[301,368],[941,368],[941,436],[888,436],[887,409],[885,438],[704,438],
       [702,421],[699,436],[628,436],[582,418],[553,427],[452,426],[444,408],[442,424],[300,417]],
       0,[[838,429,.84]],'#ffb562'],
  ]);
  const outpostPatrol=traffic([
    [695,205,44,16,696,178],[759,238,37,14,754,214],
  ],[
    [695,205,950,552,28,-.048,'M665 199L685 199 702 195 710 196 710 200 724 199 727 204 711 206 711 210 680 215 671 214 671 210 679 207 665 204Z',
      [[564,150],[950,150],[950,174],[929,207],[910,202],[888,235],[565,257]]],
    [759,238,915,559,30,-.024,'M733 232L751 233 767 228 774 230 774 232 784 234 785 238 768 240 768 244 740 246 737 243 743 239 733 237Z'],
  ]);
  const coastalPair=traffic([
    [586,207,77,21,586,240,56,15],[625,218,28,11,605,238,26,10],[724,253,39,12,723,273],
  ],[
    [585,207,960,487,19,.16,'M526 196L565 201 Q592 192 614 209L642 220 577 217Z',
      [[515,128],[922,128],[922,294],[499,294],[505,235],[507,218]]],
    [724,253,913,505,27,.12,'M698 249L715 249 Q732 244 745 255L752 259 729 258Z',
      [[504,152],[904,152],[904,246],[853,250],[791,291],[512,270]]],
  ]);
  const summitPair=traffic([
    [1422,154,57,12,1413,133,42,9],[1383,149,18,10,1380,126],
    [1546,134,68,12,1538,99,66,10],[1502,149,86,14,1513,112,59,10],
    [1505,162,49,9,1498,111,45,8],[1562,155,51,10,1555,112,49,8],
    [1498,132,51,14,1498,105],[1440,165,49,13,1449,184,36,8],
  ],[
    [1498,132,1740,1182,24,.045,'M1462 132L1488 124 1534 130 1534 135 1491 140Z'],
    [1438,165,1730,1270,26,.021,'M1405 165L1423 159 1472 163 1470 168 1444 172Z',
      [[1260,99],[1672,99],[1672,154],[1650,161],[1642,177],[1637,184],
       [1623,177],[1601,174],[1573,191],[1564,208],[1260,207]]],
  ]);
  const theedFlight=traffic([
    [1075,94,70,20,1075,58],[1145,98,53,17,1143,70,49,11],
  ],[
    [1075,94,1410,580,27,-.034,'M1027 97L1053 93 1055 90 1086 89 1116 81 1127 84 1108 90 1112 94 1073 105Z',
      [[586,92],[983,92],[994,29],[1440,33],[1440,108],[1252,102],[1210,120],[720,168]]],
    [1145,98,1394,603,32,-.03,'M1107 105L1140 96 1153 91 1183 88 1154 99Z'],
  ]);
  const drivePair=traffic([
    [900,325,37,16,900,292],[1638,330,22,10,1638,308],
  ],[
    [900,325,1170,666,35,.024,'M873 320L878 316 892 317 899 319 912 317 924 321 927 330 918 330 915 335 897 333 879 334 878 329 873 328Z',
      [[670,285],[1067,285],[1067,322],[1008,333],[963,365],[670,363]]],
    [1638,330,1720,1471,26,-.04,'M1624 330L1636 325 1653 326 1652 332 1638 335 1624 333Z',
      [[1532,250],[1672,250],[1672,380],[1581,380],[1570,293],[1560,293],[1555,378],[1532,378]]],
  ]);

  // Long capital ships move at a fraction of the escorts' projected speed.
  const invasion=traffic([
    [1047,46,48,29,970,36,46,23],[1048,77,87,29,965,45,50,20],
    [1009,96,177,25,1033,144,67,14],[1047,110,116,20,1033,143,66,12],
    [905,146,43,24,971,161,23,32],[889,161,81,16,891,186,71,9],
    [623,253,37,50,725,226,28,37],[627,279,63,14,655,210,50,8],
    [711,306,35,43,657,309,24,16],[712,323,48,13,668,313,26,8],
    [784,261,22,15,811,270,10,9],[826,237,17,14,797,229,16,10],
  ],[
    [889,157,1053,797,83,-.022,'M831 161L893 143 892 134 919 133 919 142 949 162 904 172Z',
      [[698,119],[957,120],[1095,140],[1090,176],[1035,201],[980,211],[949,235],[830,252],[687,224],[683,195]],37],
    [1010,88,1242,904,91,-.039,'M883 91L989 79 1037 60 1016 55 1017 34 1033 34 1063 28 1080 31 1079 52 1064 55 1100 81 1138 98 1041 123 932 105 882 97Z',
      [[891,0],[1314,0],[1200,109],[1188,157],[1156,146],[1101,152],[1078,198],[820,202],[816,134],[820,65],[832,88],[850,44],[878,29]],46],
    [626,261,502,937,32,-.14,'M582 281L604 274 603 225 615 226 625 259 624 223 635 222 647 268 673 283 634 286 620 283 609 287 604 282Z',
      [[535,158],[1014,160],[967,224],[935,265],[817,293],[760,340],[532,331]]],
    [714,313,534,869,34,-.19,'M680 324L696 320 696 283 704 284 711 310 711 281 720 282 730 314 748 326 717 328 702 327Z',
      [[536,183],[944,190],[935,264],[813,300],[746,345],[536,381]]],
    [784,261,958,548,16,.076,'M770 254L776 253 779 261 790 260 789 253 795 251 799 270 792 269 788 265 777 267 772 270Z'],
    [826,237,951,539,16,.076,'M817 231L822 236 830 234 832 229 836 241 833 243 824 239 816 244Z'],
  ]);
  const imperialPatrol=traffic([
    [730,145,23,17,735,113],[742,165,99,20,737,203,81,17],
    [843,197,15,14,816,208],[871,217,18,15,875,245],
  ],[
    [742,159,358,1160,157,.018,'M667 163L704 153 718 144 708 141 710 136 738 136 736 143 728 144 746 154 817 176 736 178Z',
      [[432,122],[1160,122],[1160,207],[438,211]],71],
    [843,197,607,1104,22,-.052,'M833 203L836 188 840 192 848 194 853 189 854 192 852 206 846 200 839 199Z'],
    [871,217,635,1132,22,-.052,'M859 224L862 207 867 211 877 214 882 208 883 211 880 224 873 219 864 218Z',
      [[611,154],[1140,140],[1141,269],[987,272],[976,174],[965,255],[607,271]]],
  ]);

  const battle=traffic([
    [1357,104,44,31,1311,99,14,16],[1354,132,102,27,1311,99,14,16],
    [1207,162,166,23,1252,219,33,12],[1367,159,145,29,1464,183,10,9],
    [1141,171,101,19,1153,201,51,9],[1337,185,171,29,1309,241,21,16],
    [1336,203,117,26,1309,241,21,16],[1263,149,77,20,1301,105,18,12],
    [1442,250,30,31,1401,243,18,16],[1513,223,29,29,1499,173,17,17],
    [628,337,46,20,655,378,32,10,.34],[660,347,55,16,648,369,25,9,.51],
    [712,353,61,26,777,333,38,11,.68],[743,366,25,14,773,334,19,10,.57],
    [806,402,53,21,807,369,46,16,.6],[608,249,56,29,590,206,42,20,.38],
    [676,263,78,35,591,192,33,21,.63],[736,262,73,46,693,193,47,23,.66],
    [734,284,91,45,694,191,41,28,.69],[835,274,64,30,824,330,53,12,.63],
    [815,302,82,26,813,337,46,15,.67],[890,299,44,13,906,317,31,7,.62],
  ],[
    [1285,157,1536,1014,114,-.041,'M1085 166L1241 142 1345 117 1328 113 1327 93 1344 91 1379 84 1389 107 1375 114 1419 138 1467 161 1435 185 1449 194 1355 219 1246 203Z',
      [[802,34],[1070,77],[1231,73],[1409,78],[1540,165],[1601,229],[1582,313],[1381,273],[1135,248],[956,253],[947,232],[933,253],[895,207],[891,228],[853,198]],71],
    [1442,251,1660,676,29,.082,'M1424 270L1423 235 1432 235 1436 248 1450 247 1450 234 1459 234 1461 269 1452 269 1448 256 1436 257 1433 270Z'],
    [1513,223,1720,736,29,.082,'M1494 206L1505 207 1507 219 1517 216 1520 204 1529 206 1532 240 1521 240 1517 227 1507 229 1506 240 1496 241Z'],
    [810,402,391,1580,21,-.1,'M775 390L809 395 835 393 822 402 837 411 814 408 786 407 801 401Z'],
    [718,352,313,1610,20,-.076,'M669 333L702 345 727 346 749 352 721 354 744 370 724 369 699 360 673 359 692 351Z'],
    [766,276,238,1736,19,-.068,'M687 235L751 252 802 262 828 268 848 258 883 269 880 273 849 265 818 273 845 281 835 289 805 288 843 303 879 311 854 315 800 301 763 306 722 294 686 300 681 290 735 281 744 275 710 260 724 253Z'],
  ]);
  function behind(draw,...edge) {
    const area=points(edge);
    return (c,t)=>reach(c,t,draw,area);
  }
  const volley=(x,y,u,v,period,offset)=>bolt(x*X,y*Y,u*X,v*Y,period,offset,.35);

  return {

    // Corellia
    'bela-vistal':[
      vistaFlight,sky(91,11,19,5),mistAt(75,78,107,66,3),mistAt(108,66,138,60,3),
      banner(195,61,3.6,15),banner(207,81.5,1.8,6.4),banner(225.6,82.8,1.9,8),fountain(190.6,93,6.9),
      ring(190.6,93,6.8),
      fixtures(1024,585,1052,564,1109,560,1131,615,1331,602,1428,585,1617,539,1656,566),
    ],
    'vreni-island':[
      vreniDock,banner(192,56.6,1.9,8.1),banner(140.2,71,2.7,7.6),banner(57.3,92.1,1.1,4.1),
      banner(60.7,92.4,1.1,4.5),banner(82.6,87.3,.8,2.9),banner(86,88,.7,2.8),banner(102,83.6,.7,3.1),
      banner(105.2,84,.7,2.8),
      fixtures(1195,270,1253,270,917,361,945,361,964,435,1026,435,678,478,741,478,788,526,834,529,1321,439),
      lake(54,89,82,89,79,93,65,92),lake(116,112,131,111,142,115,126,115),
      lake(144,118,163,118,165,126,149,124),
    ],
    'doaba-guerfel':[
      guerfelFlights,guerfelDocks,sky(129,16,24,9),sky(168,14,19,8),mistAt(94,67,113,65,2.4),
      mistAt(132,53,154,49,2.5),
      lake(106,106.8,114,106,121,106.8,141,111,149,113,140,112,129,110,119,107.8),
      lake(151,113,174,116.4,191,119,209,121,204,127,188,129,176,133,161,132,157,130,185,123,166,117),
      fixtures(1235,299,1264,297,1416,311,1104,370,930,478),
    ],

    // Dantooine
    dantari1:[
      sky(86,45,27,9),flame(1123,670,42),flame(1504,677,44),flame(1344,597,42),steam(130,80,2.6,20),
      steam(143,72,6.6,16.4),steam(162,73,1.5,5),steam(208,83,4,9),
      fixtures(584,539,712,564,849,527,890,531,934,527,962,527,1045,524,1407,557,1434,632,1592,517,1630,515),
      swag(197,70.4,216,65.5,2.5,4.6),banner(191.7,70.4,5,16.8),banner(188,69.6,2.6,12),
      banner(216.5,64.8,2.2,8.6),field(60,96,41,5),field(101,111,49,8),field(134,119,22,9),
      field(221,134,30,11),
    ],
    dantari2:[
      sky(130,32,36,11),sky(176,12,22,9),flock(88,38,63),steam(127,73.6,3.7,10),
      steam(176.4,65.2,7.5,12.7),steam(225.3,67,8,15),steam(198.6,60.4,2.6,6.6),
      lake(79,83.3,96,83.7,98,84.5,81,84),
      lake(109,86,131,89.9,133,90.4,124,92.6,121,92.6,130,90.4,108,86.5),field(90,115,38,5.5),
      field(143,121,35,7),field(186,139,63,11),
    ],
    dantari3:[
      sky(141,35,32,10),steam(142.3,66.3,12,18),steam(212.4,61,8,9),swag(187,40,193,40,1,2),
      banner(219,47,1.6,4),field(100,125,24,5),field(180,141,65,7),
    ],
    abandoned:[
      sky(131,32,33,11),sky(207,15,37,11),dust(93,92,180,94,2),field(92,121,35,6),field(185,137,52,7),
    ],
    jeditemple:[
      sky(130,40,31,9),steam(66,71,-6,12),flock(99,51,54),field(128,129,45,7),field(204,138,48,8),
    ],
    cystalhunter:[
      sky(107,39,29,8),crystals(1304,420,1454,457,1487,418,1227,488),swag(158,78,174,73,2,3),
      field(170,121,67,5),field(225,133,28,7),
    ],
    janta:[
      sky(143,17,37,8),banner(165,51,4,14),banner(191,50,4,14),field(62,134,54,7),field(117,126,58,6),
    ],
    mokk:[
      sky(144,29,31,8),lanterns(1009,716),fixtures(1091,653,1136,627,1216,531,1357,533,1591,523),
      banner(176,67,6,17),swag(206,71,245,62,4,8),field(63,123,57,8),
    ],
    kunga:[
      sky(146,21,44,12),sky(202,25,34,9),steam(123,80,4,11),field(55,136,36,6),field(107,140,79,8),
    ],
    warren:[
      sky(161,20,33,12),flock(88,36,79),dust(112,85,201,86,2),field(72,135,46,7),field(118,119,47,5),
    ],
    'imperial-outpost':[
      sky(149,27,30,14),banner(139,61,4,13),banner(193,60,4,13),field(56,137,44,7),
      field(183,134,63,6),
    ],
    'dantooine-mining-outpost':[
      sky(123,36,43,10),dust(58,90,127,90,2),fixtures(1254,568),field(101,137,76,8),
      field(191,143,66,9),
    ],
    'dantooine-pirate-outpost':[
      sky(124,35,42,10),swag(165,49,186,49,2,4),swag(169,74,190,74,2,3),banner(228,66,4,11),
      field(65,137,55,7),field(101,119,69,6),
    ],

    // Dathomir
    prison:[
      sky(135,20,22,11),haze(77,63,145,49,4),haze(68,108,157,128,7),haze(176,83,247,96,4),
      signals(1331,586,1493,623,1517,624),fixtures(1268,510),molten(140,104,0,10,1.5),
    ],
    lessersarlacc:[
      sky(158,13,11,7),volcano(226,20,6,8),ash(226,20,11,22),haze(60,45,192,49,5),
      haze(81,87,159,106,4),haze(164,90,207,78,3),lake(155,126,171,125,188,135,173,137),
    ],
    dathpod:[
      sky(181,18,13,6),haze(84,64,119,63,4),haze(98,98,156,83,3),haze(139,79,181,62,4),
      haze(211,85,255,63,5),steam(198.3,83.4,9.3,13),flame(1252,663,17),
    ],
    mistyfalls:[
      sky(152,17,31,8),cascade(146,37,-3,5,4),cascade(136,43,-3,10,2),cascade(142,43,-1,7,1),
      cascade(178,31,-6,23,4),cascade(183,30,-4,15,1),cascade(204,30,-17,40,8),
      cascade(213,30,-13,39,7),cascade(227,35,-4,10,2),cascade(222,47,-4,19,2),
      cascade(233,56,-4,15,4),cascade(228,72,-3,6,3),cascade(220,80,-3,7,6),cascade(121,63,-3,7,3),
      cascade(163,103,-2,4,6),spray(54,57,139,52,5),spray(96,78,240,69,8),spray(75,107,180,96,5),
      spray(155,136,256,123,6),
    ],
    tarpit:[
      sky(146,25,12,9),haze(101,68,169,81,5),haze(124,86,202,83,3),haze(199,94,256,89,3),
      banner(85,49,7,30),banner(201,35,5,23),swag(176,34,195,21,2,4),lanterns(523,399,1364,192),
      fixtures(660,511,755,383,972,351,1178,292,1437,266),
      lake(141,97,186,99,193,104,224,107,206,116,160,109),ring(167,106,6),ring(216,105,9),
    ],
    nightsister:[
      sky(138,26,32,11),haze(76,84,146,78,3),haze(92,116,190,127,6),haze(143,107,189,104,3),
      swag(154,70,166,71,1,3),magic(1293,204,1264,210),fixtures(1243,415),
    ],
    singing:[
      sky(150,21,24,11),haze(81,82,176,92,5),haze(143,59,169,52,3),haze(187,72,224,86,4),
      haze(201,101,255,92,4),banner(142,60,3,11),banner(228,60,4,13),magic(1262,381),
      lake(179,117,187,116,202,122,196,127,191,122),
    ],
    nightvssing:[
      sky(131,21,20,13),haze(44,70,110,65,5),haze(151,75,214,61,5),haze(115,118,191,133,6),
      haze(176,100,255,99,5),banner(94,65,4,14),magic(1186,349,1299,473),
      coals(723,523,921,563,1516,609),
    ],
    nightspider:[
      haze(50,71,106,62,4),haze(53,89,109,80,4),haze(83,111,145,109,7),haze(144,86,211,92,3),
      flame(865,514,29),flame(1292,582,30),flame(1385,524,30),banner(138,59,3,13),banner(203,72,3,11),
      lanterns(1075,434,1263,278,1290,261),
    ],
    slavecamp:[
      sky(141,16,24,11),volcano(91,45,4,9),ash(91,44,21,19),haze(55,84,119,79,3),haze(73,95,168,93,5),
      haze(123,117,229,126,7),magic(1072,210,950,392,867,431,1616,475),steam(165,34,13,19),
      banner(144,73,5,19),banner(241,45,7,23),swag(165,52,185,47,4,5),swag(221,33,247,27,5,6),
      coals(1494,549),
    ],
    'dathomir-trade-outpost':[
      sky(137,28,16,10),haze(49,51,130,56,4),haze(89,98,155,102,4),haze(149,106,230,97,5),
      banner(183,29,6,23),swag(140,68,159,66,2,3),swag(205,63,232,60,3,4),swag(163,66,180,64,3,3),
    ],
    'dathomir-survey-outpost':[
      sky(177,16,28,10),ash(91,27,16,24),haze(63,65,113,69,5),haze(45,121,108,101,6),
      haze(134,124,205,96,4),swag(145,61,172,56,3,4),signals(926,422),fixtures(1226,411,1371,447),
    ],
    'black-mesa':[
      sky(163,15,19,6),haze(72,93,141,81,6),haze(171,25,217,20,3),haze(199,53,234,41,5),
      banner(142,78,7,19),banner(214,56,7,18),swag(177,86,194,89,2,3),
      fixtures(1134,613,1234,599,1186,471),lanterns(1519,544),lake(171,127,184,125,198,128,186,131),
    ],

    // Endor
    tree1:[
      sky(94,33,23,5),cascade(95,51,-1,5,3),cascade(90,68,-1,15,5),mistAt(66,81,111,87,3),
      mistAt(112,107,168,97,4),mistAt(215,91,250,81,4),steam(133,40,20,30),steam(189,55,14,17),
      steam(242,51,12,18),lanterns(1247,468,1319,470,1165,256),fixtures(1150,383,1431,393),
    ],
    tree2:[
      mistAt(56,79,146,92,5),banner(177,49,7,12),banner(139,60,3,10),
      fixtures(726,290,1097,286,1245,452,1300,453,1041,479,851,490),
      lanterns(925,167,1295,286,754,420),flame(1598,578,46),flame(1483,492,40),
      cascade(139,124,0,6,10),lake(113,133,153,131,133,139,120,142),
    ],
    lake1:[
      sky(96,33,30,10),cascade(97,74,-1,9,5),cascade(208,94,-3,10,7),cascade(223,124,3,16,9),
      mistAt(62,85,111,87,4),mistAt(222,108,255,98,3),banner(160,39,3,12),banner(194,35,4,10),
      lake(100,104,188,105,233,110,238,119,172,120,145,113,122,111),
      lake(169,119,195,121,184,128,210,128,207,135,167,129),ring(169,113,6),lanterns(1234,366),
      fixtures(919,355,1568,217),
    ],
    lake2:[
      mistAt(80,75,121,76,3),cascade(89,62,4,8,7),cascade(103,72,2,13,13),
      lake(92,87,119,87,108,92,101,92),
      lake(145,86,162,91,227,95,225,100,196,102,189,116,177,116,140,100,146,94),ring(176,102,7),
      fixtures(959,497,1537,366,1317,670),lanterns(1132,370,1449,425),banner(239,62,2,9),
    ],
    dulok1:[
      steam(149,41,-18,32),steam(178,60,-12,17),mistAt(95,71,129,67,4),mistAt(128,88,190,110,5),
      mistAt(201,110,255,121,4),banner(193,41,12,19),banner(94,57,4,8),banner(207,20,3,10),
      fixtures(905,333,1283,235,1450,457,1050,468),cascade(218,127,5,10,14),cascade(194,120,3,4,8),
    ],
    dulok2:[
      mistAt(83,79,138,83,4),mistAt(107,95,176,91,5),mistAt(178,103,231,84,4),banner(165,39,6,15),
      banner(234,39,5,13),banner(166,25,5,9),flame(1169,411,28),flame(1454,382,25),
      fixtures(1284,190,1342,426,1060,435),cascade(156,102,0,6,6),cascade(171,116,-2,5,8),
      lake(142,129,175,124,158,134,142,138),
    ],
    marauder:[
      mistAt(92,72,124,77,3),mistAt(130,107,198,103,4),mistAt(158,81,212,76,3),
      swag(107,60,128,60,2,4),swag(206,66,223,65,3,3),banner(138,60,2,10),fixtures(1044,480,820,367),
      cascade(185,85,4,21,13),cascade(207,124,-3,7,9),cascade(232,123,-4,9,5),
      lake(168,136,249,135,241,142,184,140),
    ],
    korga:[
      sky(119,21,18,7),mistAt(67,86,118,71,5),mistAt(112,114,180,98,4),cascade(160,75,-7,28,7),
      cascade(166,84,-3,18,2),cascade(132,114,-4,8,9),banner(220,68,4,9),banner(225,68,4,8),
      steam(172,66,12,27),flame(1124,442,25),flame(1025,391,22),fixtures(1241,374,1385,340,1311,434),
    ],
    orphan:[
      mistAt(80,69,120,82,4),banner(224,29,13,21),banner(136,62,9,14),swag(155,86,173,75,3,6),
      swag(213,87,237,83,4,4),flame(1283,615,29),steam(197,92,5,15),lanterns(637,523,1580,503),
      fixtures(775,571,949,600,972,587,1224,491,1374,483),
      lake(159,125,184,124,198,133,183,132,174,128),
    ],
    jinda:[
      sky(119,9,27,8),sky(91,30,14,6),mistAt(56,69,119,74,4),mistAt(115,95,183,104,5),
      mistAt(151,128,199,137,4),cascade(190,86,-4,20,8),cascade(202,101,-3,6,3),
      cascade(208,121,-5,5,8),lake(180,113,207,114,215,118,194,118),
    ],
    'endor-smuggler-outpost':[
      sky(143,13,28,10),outpostPatrol,mistAt(75,77,116,67,4),mistAt(93,98,153,105,4),
      cascade(118,56,-2,13,4),cascade(212,97,-4,12,6),cascade(159,118,-3,9,15),
      lake(169,130,205,133,242,140,191,139,187,134),swag(172,66,196,59,3,3),
      fixtures(1392,445,1529,459,1058,585,1148,587),
    ],
    'endor-neutral-outpost':[
      sky(183,12,17,9),mistAt(82,68,139,64,4),mistAt(155,107,225,90,5),cascade(158,89,-3,16,5),
      cascade(208,81,-3,8,4),lake(139,111,162,113,174,123,171,136,148,135,161,126,162,116),
      fixtures(1342,449,1425,287,835,488),
    ],

    // Lok
    volcano:[
      sky(115,29,39,13),volcano(194,27,14,16),ash(194,26,15,35),molten(169,56,-3,16,4),
      molten(141,80,-1,8,4),vapor(90,99,8,17),vapor(125,99,14,13),vapor(170,95,23,13),
      vapor(243,96,13,11),swag(234,73,245,71,1,2),brine(123,102,175,100,169,110,150,110,134,105),
      brine(107,127,155,119,147,130,130,135),
    ],
    lokimpoutpost:[
      sky(94,16,43,14),volcano(70,45,5,8),ash(70,45,32,29),steam(26,67,19,13),vapor(167,102,23,22),
      vapor(212,109,36,25),steam(235,86,21,11),
      brine(150,112,224,111,251,114,227,122,215,119,178,125,138,120),
    ],
    kimogilaskel:[
      sky(165,13,29,7),steam(102,38,-24,14),steam(219,44,5,13),steam(246,48,9,9),steam(44,85,4,9),
      vapor(128,101,15,12),vapor(176,107,26,29),vapor(229,116,12,10),vapor(160,125,7,11),
      brine(104,108,147,109,146,120,130,118,116,121),
      brine(169,114,222,116,206,123,187,126,182,120,167,118),
    ],
    kimogilatown:[
      sky(107,14,33,8),volcano(234,26,5,7),ash(234,26,9,31),steam(45,62,9,14),vapor(147,99,15,17),
      vapor(213,97,28,33),swag(105,65,120,65,2,2),swag(152,67,180,64,3,3),swag(210,71,226,71,2,3),
      pennant(187,19,26,8,7),brine(144,111,209,110,231,108,207,119,184,122),
    ],
    canyoncosair:[
      sky(134,15,29,9),ash(78,23,38,25),vapor(107,95,8,16),vapor(155,120,21,28),vapor(229,125,17,32),
      swag(203,16,230,8,3,10),banner(205,40,5,16),banner(187,54,3,11),banner(206,81,4,11),
      fixtures(1141,421),brine(138,124,172,117,166,122,158,133),
    ],
    bloodrazor:[
      ash(92,21,5,24),steam(61,52,-14,11),vapor(47,118,-24,39),vapor(85,110,-7,19),
      swag(166,0,200,0,3,12),swag(201,64,232,54,5,8),swag(132,68,158,77,3,3),
      fixtures(809,541,1259,476,1277,359,1023,527),lanterns(1578,398),
      brine(55,114,105,113,97,119,78,117,70,127,56,125),lake(160,100,181,100,172,104),
    ],
    droidcave:[
      sky(97,15,52,10),ash(62,48,27,34),steam(191,16,11,16),steam(237,26,15,28),vapor(109,105,14,16),
      vapor(173,109,15,12),vapor(225,115,30,31),swag(166,15,182,15,2,4),molten(147,72,7,13,3),
      molten(232,48,1,15,4),brine(143,127,175,120,194,120,169,128,205,140,171,139),
      blue(1409,384,1245,524),fixtures(1160,495,1522,524),
    ],
    greatmaze:[
      sky(109,12,31,7),ash(224,20,22,19),steam(103,42,7,11),vapor(88,108,11,20),vapor(62,103,-3,19),
      vapor(153,111,4,11),banner(145,64,4,16),banner(171,67,4,14),banner(188,73,4,16),
      banner(234,69,4,14),brine(83,112,117,112,114,123,81,121,96,118),
      brine(95,132,124,123,160,121,159,126,124,131,117,136),
    ],
    'lok-nyms-stronghold':[
      sky(126,13,35,10),volcano(64,34,5,8),ash(64,34,30,41),steam(87,68,-6,14),vapor(127,97,-28,19),
      vapor(222,119,-21,29),steam(148,42,-15,12),vapor(69,100,-8,18),pennant(200,10,29,-2,4),
      banner(193,46,5,10),swag(162,66,189,75,4,4),brine(177,122,250,121,255,133,204,130),
    ],

    // Naboo
    gungan:[
      sky(175,14,34,10),flock(159,23,63),
      lanterns(151,727,423,589,594,819,698,544,916,524,1094,499,1289,350),
      lake(50,77,142,78,89,86,59,93),
      lake(129,96,178,86,200,86,245,94,254,117,208,119,203,109,139,104),ring(199,97,8),
      green(144,128,22,7),
    ],
    theedfalls:[
      sky(140,15,28,9),cascade(115,44,-3,14,4),cascade(127,47,-1,15,3),cascade(140,45,-2,17,3),
      cascade(119,67,-5,20,5),cascade(147,67,-2,15,3),cascade(166,43,-9,41,8),
      cascade(188,41,-13,40,12),cascade(202,40,-5,24,5),mistAt(91,87,190,88,4),
      lake(109,100,194,101,216,111,247,118,248,131,201,125,147,119,133,122,128,112),ring(169,113,8),
      green(113,138,17,9),lakeFerries,
    ],
    deejafalls:[
      sky(161,14,22,9),sky(81,48,29,7),flock(76,50,47),cascade(107,82,-4,8,3),cascade(121,68,-9,14,3),
      cascade(170,42,-7,42,4),cascade(177,41,-9,46,9),cascade(202,29,-8,19,12),
      cascade(197,46,-13,47,12),cascade(225,26,-2,10,4),mistAt(78,95,206,95,4),
      lake(93,100,199,100,228,107,209,113,176,116,125,110),ring(165,108,6),
    ],
    amidalasbeach:[
      sky(169,10,29,7),cascade(217,30,1,11,3),cascade(225,32,1,10,2),mistAt(189,44,255,44,2),
      lake(194,46,255,46,255,75,218,75,212,68,238,68,238,58,194,56),
      lake(121,98,144,86,192,82,164,103,151,110,131,104),
      lake(219,120,232,124,235,142,210,142,217,134),ring(152,93,6),baySpeeders,
    ],
    impvsgun:[
      invasion,cascade(132,52,-1,13,3),cascade(182,44,-3,13,3),cascade(191,39,-2,13,2),
      ash(124,80,27,24),ash(143,77,26,30),flame(941,512,24),coals(816,524,1035,581),
      blue(643,542,473,544),banner(201,59,4,17),banner(195,62,3,14),
      lake(64,92,90,90,132,89,148,91,131,92,108,92,90,94,71,94),ring(136,96,4),
      lanterns(1643,332,1564,460,1396,502,1260,686),
    ],
    mordran:[
      sky(148,19,37,14),sky(211,11,31,8),cascade(104,57,1,11,2),fountain(201,76,16),
      lake(107,72,158,71,151,78,134,80,109,76),lake(154,97,204,92,197,99,182,100,163,103),
      lake(201,103,215,101,217,123,200,119,196,113),ring(203,110,6),
    ],
    weaponfacility:[
      sky(155,11,43,9),flock(116,19,48),cascade(100,54,0,8,3),banner(149,47,3,12),banner(221,49,2,9),
      lake(125,82,225,77,217,87,194,91,178,101,162,98,135,90),ring(164,89,7),fixtures(1274,694),
      lanterns(1382,690,1578,774),
    ],
    narglatch:[
      sky(124,23,25,12),cascade(86,59,-2,11,2),mistAt(33,78,82,72,2),
      fixtures(248,625,277,625,376,673),lake(71,110,118,111,112,122,83,124,63,119),
      lake(54,123,85,126,74,142,45,140),ring(91,116,5),green(157,125,20,3),
    ],
    mauler:[
      sky(130,15,24,10),cascade(91,45,-1,5,5),mistAt(57,62,91,58,2),banner(151,33,6,19),
      banner(215,42,3,15),swag(155,67,180,64,2,3),lake(50,100,172,101,145,111,81,114,61,110),
      lake(130,114,191,110,229,114,198,127,152,124),ring(149,108,6),lanterns(1465,640,1511,646),
      green(63,140,21,9),
    ],
    racingkeren:[
      sky(148,13,36,9),sky(202,11,17,7),cascade(136,27,-3,7,3),cascade(171,25,-2,10,4),
      banner(166,49,2,9),banner(189,51,2,8),lake(59,54,106,52,90,58,66,62,49,60),
      lake(95,96,137,102,135,116,105,110),ring(121,108,5),
    ],
    kaadara:[
      sky(143,21,11,7),coastalPair,cascade(203,17,-4,26,5),cascade(84,64,0,5,3),cascade(88,64,0,5,2),
      cascade(99,66,0,5,2),lanterns(329,456),fixtures(185,561),
      lake(87,84,229,87,230,97,185,109,113,103,87,96),lake(107,110,176,113,157,118,128,118,103,117),
      ring(147,99,9),green(166,142,17,8),
    ],
    'deeja-peak':[
      sky(130,30,15,9),summitPair,cascade(151,74,2,16,3),cascade(159,75,1,17,3),
      cascade(173,74,-3,14,5),mistAt(128,94,174,92,2),
      lake(70,96,143,96,142,102,125,105,164,108,159,122,116,116,87,109),ring(117,107,7),
      lanterns(1374,632),fixtures(1536,608),
    ],
    'emperors-retreat':[
      sky(129,12,41,10),flock(79,28,50),cascade(155,74,4,25,5),cascade(169,77,-1,15,2),
      cascade(193,61,5,27,5),cascade(217,61,-2,20,2),mistAt(173,91,224,90,4),
      lake(213,40,255,41,244,62,239,59,233,49),lake(199,124,231,124,214,131,181,129),ring(236,108,4),
      retreatSail,
    ],
    keren:[
      sky(111,22,28,14),cascade(94,70,-4,14,4),mistAt(69,84,96,85,2),
      lake(89,93,139,97,112,109,89,110,74,99),ring(96,103,5),
      fixtures(688,570,826,477,878,466,1354,551),
      lanterns(748,562,1280,507,1480,520,1509,513,1640,385),lake(191,114,212,110,218,140,195,140),
    ],
    moenia:[
      sky(129,15,28,10),sky(215,18,31,10),flock(67,25,65),cascade(192,64,1,16,2),
      cascade(199,65,2,15,4),cascade(229,65,2,14,3),cascade(240,65,0,12,2),mistAt(175,82,240,82,2),
      lake(129,88,254,85,246,104,184,97,169,93,132,93),lake(150,111,229,111,210,119,142,118),
      ring(207,94,6),green(231,136,18,7),riverFerry,
    ],
    theed:[
      sky(125,25,26,8),sky(190,11,14,7),theedFlight,cascade(160,61,-3,15,8),cascade(187,56,0,15,4),
      mistAt(121,75,179,77,2),lake(53,67,122,73,154,78,141,84,106,84,82,79),
      lake(141,88,166,87,181,80,194,86,195,99,163,92,148,93),ring(138,79,5),theedBoats,
    ],
    'lake-retreat':[
      sky(78,21,47,17),mistAt(3,50,89,60,4),mistAt(61,91,90,88,2),
      lake(1,91,73,91,87,99,222,101,208,112,186,120,173,143,5,143),ring(83,117,10),ring(176,106,5),
    ],

    // Rori
    reboutpost:[
      sky(164,20,17,9),cascade(84,35,0,21,5),cascade(113,36,0,9,2),cascade(174,40,-1,11,3),
      mistAt(54,63,145,64,5),mistAt(89,91,201,88,3),banner(176,59,6,12),banner(233,61,4,10),
      swag(125,71,149,67,3,3),fixtures(1329,443),lake(127,101,183,98,181,106,155,104),
      lake(160,113,234,111,238,122,221,125,176,122,174,126,154,123),ring(197,118,6),
    ],
    kobala:[
      sky(118,26,17,10),cascade(135,59,-3,16,5),cascade(241,38,-4,15,3),cascade(203,94,-6,16,5),
      cascade(216,102,-1,9,2),mistAt(27,70,127,65,4),mistAt(59,85,106,83,3),mistAt(120,109,245,114,4),
      lake(72,101,126,106,113,115,125,129,102,121,91,111,80,108),
      lake(134,115,212,121,189,128,156,123,142,127),banner(110,73,2,9),banner(122,74,2,7),
      fixtures(1081,481,1165,464),
    ],
    impencampment:[
      sky(147,31,17,10),cascade(84,48,0,11,3),cascade(89,50,1,13,3),mistAt(64,70,122,64,4),
      mistAt(70,91,118,91,4),mistAt(94,105,143,106,3),banner(143,61,6,17),banner(215,58,6,20),
      lanterns(1032,701),fixtures(1152,642,1040,475,1587,452,1243,455),
      lake(81,110,128,109,125,114,92,115),lake(66,121,106,119,87,128,66,133),ring(88,124,4),
    ],
    hyperdrive:[
      sky(133,24,25,14),drivePair,cascade(104,60,1,9,2),cascade(107,61,1,8,2),cascade(74,46,1,7,2),
      mistAt(52,73,114,76,4),mistAt(105,86,239,86,4),mistAt(50,107,110,116,4),blue(1362,340),
      banner(172,64,3,11),lake(93,102,205,101,183,107,156,115,124,114,150,108),ring(162,106,6),
    ],
    garyn:[
      sky(140,36,16,8),mistAt(43,73,131,79,4),mistAt(102,94,161,90,3),mistAt(175,98,255,95,3),
      cascade(224,45,5,21,3),cascade(162,61,-4,17,2),cascade(206,87,-4,10,4),
      lake(116,108,200,102,241,106,186,112,156,108,125,112),
      lake(130,123,175,116,200,125,163,123,138,131),ring(193,117,5),fixtures(1229,394),
    ],
    borglebat:[
      sky(182,10,25,8),mistAt(13,54,89,47,3),mistAt(53,81,116,89,4),mistAt(128,88,214,111,5),
      lake(100,110,176,113,209,113,178,117,151,116,113,115),lake(161,125,232,125,235,132,182,127),
      ring(191,125,4),marsh(82,121,14,6),marsh(237,137,13,10),
    ],
    cobral:[
      sky(137,33,17,7),cascade(94,60,-2,10,3),cascade(176,35,-6,18,3),cascade(228,24,1,9,2),
      cascade(221,74,-4,16,4),cascade(234,73,-2,13,3),mistAt(46,78,130,79,4),mistAt(126,90,247,95,4),
      banner(156,61,4,14),banner(210,59,5,14),fixtures(1109,494,1215,455,1322,496),
      lake(101,105,155,103,180,107,213,106,191,120,155,115,132,110,106,111),
      lake(137,120,184,126,166,136,97,133,126,128),ring(174,114,6),
    ],
    tortoncave:[
      sky(106,40,24,6),cascade(72,60,-1,10,2),cascade(106,64,-2,13,4),cascade(112,63,-1,9,2),
      mistAt(54,81,140,84,4),mistAt(110,100,245,98,4),
      lake(122,110,197,109,185,114,215,118,218,127,183,119,126,117),ring(163,114,6),
      marsh(234,125,14,12),
    ],
    poacher:[
      sky(164,18,21,7),cascade(129,27,1,10,3),cascade(135,27,0,9,2),cascade(151,32,0,7,4),
      mistAt(72,46,186,46,4),mistAt(81,68,175,70,3),mistAt(166,73,239,66,3),
      lake(112,67,167,61,159,69,132,74,133,70),lake(146,115,178,119,163,138,157,123),
      volley(148,73,164,66,3.1,0),volley(160,76,178,63,3.7,1.1),ring(168,74,6),ring(208,74,7),
      swag(165,86,185,78,2,4),
    ],
    barkmite:[
      sky(116,29,17,9),cascade(86,61,-3,16,4),mistAt(42,84,104,81,4),mistAt(94,89,125,95,3),
      lanterns(738,524,894,553,1255,545),fixtures(1072,565),
      lake(81,107,147,107,134,114,112,112,97,117,88,116),
      lake(113,118,131,116,128,131,108,129,105,121),ring(111,109,4),
    ],
    swamptown:[
      sky(174,12,27,10),cascade(83,48,0,6,3),cascade(82,65,1,8,3),cascade(178,63,0,10,3),
      mistAt(43,54,166,58,4),mistAt(56,83,135,82,4),mistAt(129,92,244,91,3),banner(122,53,5,14),
      banner(235,36,7,19),banner(206,67,3,12),lanterns(1223,361),fixtures(1154,475,1236,509),
      lake(108,97,190,97,176,103,119,101),lake(177,114,219,113,202,122,173,121),ring(155,99,5),
      marsh(146,115,26,5),
    ],
    narmle:[
      sky(118,31,14,9),cascade(81,70,-2,9,3),cascade(205,68,-4,13,7),cascade(251,44,-1,10,2),
      mistAt(68,57,179,47,4),mistAt(51,86,219,86,3),lanterns(877,388,949,423,1352,368,1574,365),
      lake(93,95,210,91,224,99,170,104,124,102),
      lake(95,113,126,116,138,130,179,130,165,141,126,130,111,120),ring(150,98,5),marsh(78,105,15,6),
    ],

    // Talus
    impoutpost:[
      sky(139,15,15,8),sky(246,29,10,10),imperialPatrol,steam(120,55,14,15),banner(168,48,6,20),
      banner(215,48,6,21),cascade(122,104,-2,10,4),cascade(136,111,-5,12,9),cascade(151,116,-2,6,6),
      mistAt(90,119,184,130,4),mistAt(178,100,223,93,3),green(186,137,39,4),
    ],
    creaturevillage:[
      sky(240,34,16,11),steam(104,32,-9,13),steam(136,38,-18,13),cascade(63,59,0,10,2),
      mistAt(58,78,102,78,3),swag(137,75,156,82,3,4),swag(156,82,174,82,2,3),
      lake(177,120,203,125,240,131,247,137,216,136,204,129),green(117,114,31,4),green(183,106,23,3),
    ],
    impvsreb:[
      battle,volley(172,71,143,75,2.3,0),volley(144,80,154,82,3.1,1.5),ash(139,79,35,37),
      behind(ash(166,90,-3,20),161,94,161,80,154,70,173,68,168,78,168,94),ash(206,86,38,41),
      ash(229,60,26,33),flame(900,537,23),flame(1088,598,19),flame(1345,575,21),
      swag(238,66,255,69,2,17),cascade(150,106,0,9,4),mistAt(79,126,133,111,4),mistAt(92,85,146,83,2),
      distantMist(71,43,137,58,4),
    ],
    aqualishcave:[
      sky(125,28,19,9),ash(38,49,11,14),steam(74,50,12,13),mistAt(51,78,104,87,4),banner(149,65,4,12),
      banner(201,58,4,12),fixtures(1096,468,1171,546,1165,568),cascade(216,105,-4,8,8),
      lake(176,116,201,114,196,119,202,122,175,121),lake(178,128,200,130,242,134,250,142,210,139),
    ],
    weapondepot:[
      sky(121,12,29,8),steam(105,39,12,10),steam(112,40,15,7),mistAt(54,51,134,42,3),
      mistAt(48,70,92,64,3),cascade(119,83,-4,12,4),cascade(165,97,-6,15,4),mistAt(109,93,172,114,4),
      fixtures(1164,355,1252,374),green(179,117,20,3),
    ],
    detainment:[
      sky(127,32,24,9),steam(79,55,24,9),steam(82,55,21,9),cascade(116,79,-5,15,5),
      mistAt(50,93,104,80,4),banner(165,57,7,23),banner(224,51,9,24),swag(215,96,254,77,5,4),
      lanterns(836,711,1035,694,1314,657,1599,608),fixtures(1183,642,1294,454),
      lake(146,122,162,121,175,125,155,127),
    ],
    corvsflail:[
      sky(102,22,33,16),sky(136,39,15,7),volley(198,78,167,85,2.6,0),volley(176,83,204,78,3.3,2),
      dust(121,91,185,85,2),ash(206,34,18,12),ash(183,79,13,24),flame(1204,528,24),flame(1488,492,21),
      mistAt(88,68,170,83,4),mistAt(112,123,186,106,5),green(170,126,22,4),
    ],
    flynock:[
      sky(147,22,18,10),sky(82,37,17,6),steam(119,43,7,8),mistAt(46,71,111,74,4),
      mistAt(119,103,186,105,4),fixtures(1423,486),green(97,124,23,4),green(158,138,34,5),
    ],
    erransif:[
      sky(72,26,22,11),ash(86,41,17,14),ash(64,45,14,13),mistAt(42,77,111,82,4),
      mistAt(28,117,105,95,5),mistAt(42,143,97,124,4),swag(197,67,224,67,3,4),
      fixtures(1075,495,1094,498),green(128,122,28,4),
    ],
    aakuan:[
      sky(132,27,17,6),steam(111,47,9,11),cascade(80,85,-4,8,4),cascade(92,84,-4,11,4),
      mistAt(60,101,108,92,4),banner(164,43,7,24),banner(236,26,9,34),lanterns(1191,438),
      fixtures(1297,414,1427,454,1504,373,1168,538),lake(175,117,193,115,201,120,184,125,164,122),
      green(84,130,24,5),
    ],
    khamurrabio:[
      sky(228,18,21,8),steam(83,52,14,13),steam(111,46,8,15),mistAt(76,94,100,84,4),
      cascade(126,93,-3,17,4),mistAt(97,119,134,111,4),fixtures(1208,514),green(150,108,25,3),
    ],
    decaymite:[
      sky(140,14,27,8),steam(217,38,15,16),steam(121,51,6,11),mistAt(64,47,109,55,3),
      mistAt(61,106,132,125,4),mistAt(120,131,182,116,4),cascade(103,94,-1,14,2),
      cascade(149,117,0,12,2),lake(167,97,192,93,195,97,183,100),magic(1402,520),fixtures(1494,624),
      green(71,117,16,3),
    ],
    binyare:[
      sky(71,41,12,6),steam(240,12,2,14),steam(247,8,1,12),ash(98,57,14,12),ash(112,63,15,8),
      mistAt(65,87,102,84,4),banner(210,37,10,32),banner(159,47,5,16),swag(122,82,141,83,2,3),
      swag(143,87,164,89,2,3),swag(197,89,222,81,2,5),swag(225,77,255,69,4,9),
      lanterns(816,669,1524,584,1641,610),fixtures(1004,654,1152,499,1278,511),
      lake(166,114,183,111,193,119,177,118),
    ],
    dearic:[
      sky(148,24,20,7),steam(224,47,15,8),steam(239,49,15,7),mistAt(63,43,143,55,3),
      mistAt(64,88,123,78,4),mistAt(84,109,126,100,4),cascade(111,78,-6,9,2),cascade(111,94,-3,10,3),
      fixtures(1332,467,1194,179),green(100,132,29,4),
    ],
    nashal:[
      sky(143,28,25,6),steam(217,17,23,14),steam(223,20,15,10),mistAt(67,53,146,59,4),
      mistAt(63,69,107,68,3),cascade(89,77,-2,15,3),swag(202,68,246,55,6,7),swag(175,88,194,83,3,3),
      banner(155,58,4,15),lanterns(862,777,1021,644,1147,612,1306,540,1441,582,1644,512),
      fixtures(985,628),lake(164,127,204,128,200,139,186,138),
    ],

    // Tatooine
    jabbaspalace:[
      sky(119,20,48,15),sky(181,15,29,9),banner(182,49,5,16),banner(208,49,4,16),
      swag(42,87,71,97,2,4),swag(195,111,214,105,2,3),dust(78,97,143,96,2),sandAt(62,118,181,106,4),
    ],
    forttusken:[
      sky(161,11,40,8),swag(150,35,165,34,2,2),banner(158,50,4,12),dust(34,82,87,78,3),
      dust(155,95,255,91,2),sandAt(103,114,248,120,3),sandAt(161,142,253,134,3),
    ],
    jawatraders:[
      sky(130,19,49,11),swag(109,82,129,78,2,3),swag(134,71,163,70,3,4),swag(185,76,201,76,1,3),
      swag(202,77,232,71,3,4),lanterns(891,515),fixtures(1128,513,1161,464),dust(46,85,104,87,2),
      sandAt(96,99,223,101,3),sandAt(149,127,255,137,3),
    ],
    darklighter:[
      sky(136,24,42,12),sky(230,15,21,8),swag(33,45,55,43,3,6),swag(38,12,89,12,8,13),
      swag(215,63,233,64,1,2),fixtures(1204,511,1373,510,279,676,425,656),dust(56,73,128,63,2),
      sandAt(78,100,189,94,3),dust(164,119,215,111,2),
    ],
    kraytgraveyard:[
      sky(124,12,21,7),dust(61,62,145,56,2),dust(36,82,121,84,3),sandAt(58,98,128,95,3),
      sandAt(93,116,192,109,2),swag(189,91,225,86,2,3),
    ],
    larshomestead:[
      sky(158,10,44,8),dust(35,49,124,53,2),dust(132,34,206,29,2),sandAt(68,91,139,87,2),
      sandAt(125,118,245,104,3),sandAt(157,127,255,141,3),
    ],
    kenobishouse:[
      sky(171,12,29,9),sky(85,25,28,9),dust(26,62,106,66,2),sandAt(91,99,210,100,3),
      sandAt(127,120,202,115,2),swag(212,67,245,60,4,4),
      lanterns(863,118,1068,449,1243,499,1450,493,1625,384),
    ],
    sarlacc:[
      sky(144,17,45,13),sky(218,15,34,12),swag(10,60,59,74,6,6),swag(205,96,222,91,1,3),
      dust(66,56,173,51,2),dust(81,83,137,91,4),sandAt(99,102,224,83,3),sandAt(64,113,149,103,3),
      dust(140,129,201,118,3),
    ],
    pod:[
      sky(115,11,44,9),sky(224,12,25,7),dust(59,42,113,46,1.6),dust(120,54,187,46,1.8),
      dust(211,55,255,49,1.6),dust(0,46,53,54,2.6),dust(47,53,118,64,2.9),dust(106,62,162,72,2.2),
      sandAt(0,86,64,99,4.6),sandAt(49,96,145,116,3.7),sandAt(142,116,201,126,2.6),
    ],
    skeleton:[
      sky(157,17,46,9),swag(36,23,92,8,5,9),lanterns(273,389),dust(90,81,158,77,3),
      dust(125,91,210,82,3),sandAt(92,101,189,109,3),sandAt(136,120,204,107,3),
      dust(193,120,255,123,3),
    ],
    racingmosespa:[
      sky(134,17,30,8),swag(40,24,91,7,5,8),banner(166,44,6,19),banner(214,33,8,26),
      swag(221,59,255,41,2,5),pennant(127,89,10,1,2),pennant(147,95,5,2,2),dust(46,91,100,84,2),
      sandAt(71,100,117,91,3),sandAt(103,111,221,133,4),
    ],
    bestine:[
      sky(126,19,45,12),sky(211,19,36,17),swag(197,99,231,89,3,5),swag(237,87,255,80,2,6),
      swag(146,84,168,79,2,2),fixtures(1184,539),dust(42,80,84,74,2),dust(115,97,225,89,2),
      sandAt(73,116,181,110,4),sandAt(149,128,235,136,2),
    ],
    'mos-eisley':[
      sky(175,15,42,10),swag(2,61,51,53,5,6),swag(30,63,56,75,2,3),swag(180,111,209,101,5,5),
      swag(211,102,232,106,3,6),dust(78,60,130,50,2),dust(66,86,139,87,2),sandAt(111,101,181,96,3),
      dust(69,113,131,118,2),
    ],
    'mos-entha':[
      sky(137,22,43,11),swag(158,91,177,84,1,3),swag(192,86,211,79,2,3),dust(35,75,101,69,3),
      dust(50,98,128,91,2),sandAt(93,107,182,105,3),sandAt(135,121,211,110,2),
    ],
    'mos-espa':[
      sky(148,13,42,10),swag(44,26,80,14,6,10),banner(213,51,3,11),swag(157,87,179,84,3,3),
      dust(85,60,157,58,2),dust(100,98,189,101,2),sandAt(135,108,245,119,3),fixtures(49,454,424,710),
    ],
    'mos-taike':[
      sky(150,37,31,9),sky(231,22,22,12),swag(131,87,151,82,2,3),swag(175,86,195,81,2,4),
      dust(55,77,125,66,3),dust(108,95,210,99,2),sandAt(121,106,254,113,4),sandAt(166,122,228,128,3),
    ],
    wayfar:[
      sky(136,14,33,10),swag(44,16,92,4,2,7),swag(143,82,162,86,2,2),swag(196,93,218,87,2,4),
      dust(66,69,114,63,2),dust(94,95,154,101,2),sandAt(125,112,190,111,4),sandAt(159,132,249,129,3),
    ],
    anchorhead:[
      sky(139,26,37,8),swag(63,34,97,52,7,10),swag(95,83,126,89,1,4),
      lanterns(465,463,469,746,694,625,983,610),
      fixtures(1127,585,1347,589,1279,218,1327,215,1364,214),dust(100,62,160,66,2),
      sandAt(116,111,196,104,3),sandAt(130,122,238,128,3),
    ],
    'jawa-mountain-fortress':[
      sky(104,23,37,15),sky(153,12,14,9),swag(209,96,234,89,2,4),lanterns(299,641),fixtures(1495,704),
      dust(46,77,113,70,3),dust(73,94,167,97,2),sandAt(72,114,176,105,4),sandAt(124,127,250,119,3),
    ],
    'imperial-oasis':[
      sky(117,16,26,8),dust(47,61,132,55,2),banner(195,46,4,18),swag(224,91,237,87,1,3),
      fixtures(1173,498,1275,284),lake(133,94,166,92,222,99,219,106,160,104,148,111,140,108),
      ring(169,99,5),
    ],

    // Yavin IV
    woolamander:[
      sky(95,35,13,9),mistAt(63,81,99,73,4),mistAt(83,104,139,96,3),
      fixtures(950,630,1004,555,1080,612),lake(92,114,141,112,138,116,101,117),
      lake(147,116,219,116,211,127,175,127,161,123),ring(177,119,6),green(122,133,12,8),
    ],
    blueleaf:[
      sky(136,27,7,5),mistAt(62,89,135,83,4),mistAt(109,86,160,84,3),mistAt(208,83,240,70,4),
      lake(151,105,202,107,178,109,142,108),lake(135,126,177,122,204,122,188,135,163,131,148,127),
      ring(175,127,6),green(139,118,12,5),
    ],
    exarkun:[
      sky(112,36,26,10),sky(158,30,15,6),mistAt(51,73,112,62,4),mistAt(64,94,126,78,4),
      mistAt(85,103,142,122,5),mistAt(186,106,244,97,4),cascade(107,92,-2,12,2),banner(163,58,3,15),
      banner(201,58,3,16),coals(1188,521),
    ],
    massassi:[
      sky(144,33,21,9),sky(230,26,18,9),mistAt(72,71,134,59,5),mistAt(111,89,163,87,3),
      fixtures(693,601,874,651,1065,604,1193,603,1529,530),lanterns(884,787,1586,818),
      swag(92,100,114,104,2,3),swag(185,104,201,98,2,3),lake(149,117,188,118,206,131,151,126),
    ],
    'yavin4-labor-outpost':[
      sky(138,32,25,9),flock(83,39,36),mistAt(56,76,101,63,4),dust(99,104,137,102,1),
      dust(198,117,247,111,4),fixtures(632,522,915,425,978,589,1516,358,1608,335),
    ],
    'yavin4-mining-outpost':[
      sky(151,33,14,6),steam(179,49,39,37),mistAt(65,63,116,68,4),mistAt(52,90,87,85,4),
      cascade(223,112,-4,11,4),lake(120,116,167,120,197,123,188,126,163,123,142,122),
      lake(169,125,216,125,208,135,185,133),ring(219,125,4),
      fixtures(1309,549,1412,482,1490,476,1647,494,1098,527),
    ],
    'yavin4-imperial-fort':[
      sky(147,39,17,8),sky(247,29,9,10),flock(104,46,44),mistAt(62,85,99,88,3),mistAt(99,70,138,62,3),
      mistAt(170,96,212,89,3),lake(123,105,184,111,220,113,200,122,162,116,137,117,137,111),
      ring(185,115,7),
    ],

    // Kashyyyk
    'kashyyyk-kachirho':[
      sky(228,22,9,4),mistAt(73,50,128,45,4),mistAt(64,68,95,65,3),cascade(97,51,-4,14,3),
      cascade(77,70,-3,9,3),banner(151,61,4,14),banner(221,61,3,14),
      lanterns(1619,500,1226,604,1463,590),lake(65,91,125,92,158,94,151,95,128,94,113,100,85,97),
      lake(111,103,180,105,167,111,150,110,139,112,126,110,113,114),ring(132,107,5),
    ],
    'kashyyyk-dead-forest':[
      sky(246,61,10,9),mistAt(71,61,120,55,4),mistAt(102,104,172,109,3),mistAt(185,92,254,88,3),
      cascade(209,91,2,9,3),cascade(224,94,2,7,2),banner(174,57,3,14),banner(90,61,2,10),
      lake(150,110,245,107,254,120,211,123,177,116),ring(188,113,7),
    ],
    'kashyyyk-hunting-grounds':[
      sky(86,26,14,8),mistAt(47,63,94,54,3),mistAt(63,105,110,98,4),mistAt(125,106,165,113,4),
      mistAt(194,133,252,119,5),cascade(98,93,-3,12,6),cascade(163,96,-2,17,3),cascade(172,96,0,23,3),
      cascade(214,114,-3,17,8),cascade(230,111,-1,11,3),banner(150,46,4,9),banner(228,48,4,11),
      fixtures(868,311,1040,278),green(155,71,24,2),
    ],
    'kashyyyk-rryatt-trail':[
      sky(78,56,15,9),mistAt(53,80,133,67,4),mistAt(88,91,114,85,3),banner(136,69,3,15),
      banner(194,44,5,21),lanterns(846,686,1208,617,1356,556,1611,616,1366,201,1151,384,1556,484),
      fixtures(1246,377),lake(66,92,88,95,100,98,96,101,76,99),
    ],
    'kashyyyk-blackscale-compound':[
      sky(132,21,36,10),cascade(162,52,-1,11,2),steam(220,65,18,29),steam(140,72,12,20),
      mistAt(45,70,101,76,4),swag(118,79,139,81,2,2),swag(225,77,237,74,1,3),
      fixtures(1159,618,1582,430),cascade(152,111,-3,5,6),lake(78,87,100,87,92,94,67,93),
      lake(143,118,197,125,193,130,166,126,161,122),ring(157,119,4),green(203,111,22,3),
    ],
    'kashyyyk-slave-camp-one':[
      sky(97,17,12,9),mistAt(82,62,132,54,4),cascade(94,58,-3,7,4),cascade(112,97,-3,11,3),
      cascade(132,106,-5,17,7),cascade(239,114,-3,27,7),mistAt(136,122,204,137,6),
      mistAt(206,139,255,131,5),swag(193,58,225,69,4,6),swag(167,66,177,62,2,3),banner(188,58,4,14),
      fixtures(1193,346,1212,343),lake(40,66,82,67,68,75,70,78,49,82),
    ],
    'kashyyyk-slave-camp-two':[
      sky(239,26,14,11),mistAt(57,59,120,46,3),mistAt(207,83,247,95,3),banner(75,61,5,16),
      swag(96,83,117,84,2,3),swag(115,76,139,80,3,3),swag(198,88,214,90,2,3),flame(1030,648,22),
      flame(1272,648,22),fixtures(1082,257,1231,216,1263,247),
      lake(187,114,222,112,236,108,256,107,256,129,221,124,200,119),ring(229,119,6),
    ],
    'kashyyyk-wookiee-village':[
      sky(84,49,8,6),mistAt(49,71,103,64,3),mistAt(86,114,130,108,4),cascade(102,80,-3,9,3),
      cascade(112,101,-1,8,2),banner(163,65,6,23),banner(194,62,4,16),banner(149,70,2,11),
      lanterns(1006,703,1266,615),fixtures(1475,584,1139,367,1363,394,1622,167,787,438),
      lake(62,82,80,83,69,86,88,92,68,95),
    ],
    'kashyyyk-rodian-hunters-camp':[
      sky(239,28,13,8),flock(214,44,35),mistAt(198,90,255,78,4),mistAt(165,111,206,105,3),
      swag(107,45,149,47,6,4),fixtures(432,357,1413,537,1436,501),
      lake(205,100,246,99,256,101,252,113,236,111,217,106,190,103),
      lake(201,124,224,120,230,127,207,129),ring(218,110,4),
    ],
    'kash-etyyy-gate-to-kachirho':[
      sky(173,14,12,7),mistAt(100,28,151,35,3),mistAt(60,75,120,77,4),mistAt(132,45,239,39,3),
      mistAt(128,122,175,130,4),mistAt(217,116,255,108,4),cascade(105,67,-2,8,4),
      cascade(133,97,-2,4,4),cascade(187,119,-1,6,5),cascade(212,126,-5,10,9),
      cascade(241,128,-4,14,11),banner(168,59,5,18),banner(215,58,4,18),fixtures(986,493,1376,588),
    ],
    'kash-etyyy-rodian-hunters-camp':[
      mistAt(54,58,73,63,3),mistAt(141,44,183,38,3),cascade(166,49,-1,10,4),cascade(149,53,-1,9,3),
      cascade(96,93,2,5,7),swag(133,71,160,66,3,4),swag(202,54,237,66,4,3),banner(239,36,10,26),
      banner(118,59,4,13),lanterns(1100,717,1457,613,1249,504),fixtures(1264,640,1298,463),
      lake(120,104,147,111,140,114,152,121,151,129,126,118),ring(127,111,3),
    ],
    'kash-etyyy-hracca-glade-camp':[
      sky(133,18,31,11),flock(82,41,40),mistAt(42,52,86,58,3),mistAt(83,67,160,59,3),
      swag(174,67,193,66,2,3),swag(205,66,220,71,1,4),swag(141,65,161,67,1,2),fixtures(990,512),
      cascade(163,107,-1,5,7),lake(126,118,182,114,168,123,161,121,132,122),ring(155,118,5),
      green(185,124,10,6),green(123,94,20,3),
    ],
    'kash-etyyy-arcona-compound':[
      sky(146,16,15,6),cascade(116,55,-1,5,3),cascade(116,62,-2,10,7),mistAt(89,76,131,75,3),
      mistAt(179,92,247,82,4),swag(156,48,179,47,2,2),swag(184,63,207,59,2,2),fixtures(1238,287),
      lake(116,93,142,95,133,96,189,99,214,106,189,107,145,101,122,98),
      lake(159,104,207,110,214,118,192,120,181,115,167,113),ring(187,111,6),cascade(227,95,-3,12,10),
      cascade(215,111,3,11,6),
    ],

    // Kkowir
    'dead-mysess':[
      sky(233,45,17,7),mistAt(96,86,203,93,5),mistAt(84,104,159,98,3),magic(1141,353,1117,554),
      blue(522,755,553,762,788,869),lake(105,110,165,107,200,109,167,113,142,111,121,113),
      lake(147,119,190,115,185,122,165,120,147,126),lake(186,125,245,124,232,139,202,134),
      ring(214,130,5),marsh(202,112,10,5),
    ],
    'dead-grave':[
      mistAt(51,76,108,68,4),mistAt(121,86,189,77,4),mistAt(84,104,155,100,3),banner(100,70,3,12),
      swag(221,68,234,71,2,8),blue(272,797,528,831,682,859),
      lake(111,106,157,102,178,103,137,108,119,111),
      lake(160,116,219,119,243,121,229,125,202,121,171,125),ring(142,106,5),marsh(227,134,19,7),
    ],
    'dead-web':[
      cascade(132,46,-8,36,5),cascade(157,28,-6,31,5),cascade(182,26,-13,31,14),
      cascade(211,21,-7,13,10),cascade(208,38,3,29,3),cascade(152,59,-6,47,13),
      mistAt(80,90,133,108,5),mistAt(123,107,207,113,5),blue(1230,616,339,789),
      lake(104,117,157,114,155,121,110,120),lake(143,124,217,122,234,129,207,129,181,139,149,136),
      ring(190,126,6),
    ],
    'dead-entrance-dead':[
      sky(132,17,19,8),mistAt(51,82,135,88,4),mistAt(126,78,224,81,4),mistAt(182,96,226,104,3),
      blue(234,777,409,898,706,830,1118,776),lake(94,95,154,92,141,101,117,101),
      lake(177,108,208,111,192,116,201,126,191,126,193,115),ring(128,97,6),marsh(113,113,7,3),
    ],
    'dead-entrance-kkowir':[
      sky(130,15,15,7),mistAt(106,98,159,106,4),mistAt(167,91,214,94,3),banner(161,50,5,30),
      banner(223,47,5,32),lanterns(1083,776,1229,683,1530,672,1273,309,1497,549,819,399),
      fixtures(1324,636,1025,548,664,253),blue(240,735,405,755,787,765),
      lake(91,127,134,123,131,133,91,132),ring(125,128,4),
    ],
    'dead-kerritamba':[
      sky(142,26,28,12),mistAt(48,81,146,89,4),mistAt(110,94,202,91,3),
      fixtures(1041,433,1322,380,1519,479),swag(184,63,190,65,1,2),swag(217,60,226,60,1,3),
      lake(116,99,205,96,181,103,150,111,112,109),
      lake(151,117,222,123,253,126,253,140,221,131,200,126,167,124),ring(169,102,8),
      blue(130,725,358,791),
    ],
    'dead-arena':[
      sky(176,9,18,9),mistAt(51,62,100,60,3),mistAt(75,90,140,84,4),mistAt(187,91,247,93,3),
      banner(142,54,4,18),banner(218,54,5,22),flame(1001,250,28),flame(1284,259,26),
      flame(1138,277,17),flame(936,345,28),fixtures(1013,559,1291,573),blue(384,833,930,765,1402,642),
      lake(125,103,167,97,178,98,192,103,184,111,169,109),
      lake(206,102,234,102,222,107,240,114,218,120,212,111),ring(174,105,5),
    ],
    'dead-myyydril':[
      sky(128,20,12,8),mistAt(49,96,144,104,4),mistAt(139,98,210,89,4),blue(1265,475,1393,719),
      banner(229,40,8,19),swag(128,74,150,77,1,12),fixtures(1039,525,1416,396),lanterns(1634,444),
      lake(102,108,148,106,133,110,182,114,137,116,89,112),lake(192,122,232,121,205,132,170,127),
      ring(115,111,6),
    ],
    'dead-abandon':[
      mistAt(65,60,139,64,4),mistAt(83,101,189,98,3),banner(109,65,3,10),banner(216,74,3,10),
      fixtures(493,544,715,555,1007,563,1155,564,1286,526,1454,550),blue(385,852),
      lake(123,109,213,103,235,111,176,113,142,111),lake(168,115,205,118,181,130,166,126),
      ring(195,111,6),
    ],

    // Mustafar
    'volcano-crash':[
      volcano(187,29,10,-16),ash(189,28,-37,33),molten(237,27,-1,16,6),steam(243,50,10,21),
      molten(235,93,-7,19,6),vapor(222,113,23,18),vapor(103,107,-12,17),
      current(145,105,113,111,166,117,2),current(161,121,202,132,246,138,4),
      current(252,131,237,125,203,125,2),
    ],
    'new-mining-facility':[
      volcano(152,20,8,-20),ash(152,20,-21,29),ash(233,31,22,16),ash(246,46,10,10),steam(138,72,3,10),
      steam(141,62,9,13),steam(153,54,12,9),steam(225,73,6,9),steam(239,86,11,14),
      behind(molten(87,77,0,20,4),84,78,91,77,91,85,84,85),molten(120,95,-6,19,5),
      molten(162,107,-9,21,6),molten(185,112,2,17,4),current(104,115,144,123,170,137,4),
      swag(146,72,167,77,3,3),swag(188,77,212,75,3,3),
      fixtures(1167,526,1178,869,1409,705,1617,653,1325,641),
    ],
    'old-mining-facility':[
      volcano(78,49,6,18),ash(78,49,57,46),molten(62,76,0,15,3),current(113,90,98,96,87,98,1.5),
      vapor(65,92,27,12),vapor(141,113,15,19),banner(214,67,10,21),lanterns(813,704,1422,641),
      fixtures(1049,673,1142,696,1322,537,1159,555),lake(143,131,203,114,213,122,164,132),
    ],
    'striking-mining-camp':[
      sky(120,14,23,10),ash(58,54,16,28),steam(104,56,17,22),steam(144,67,19,24),vapor(103,107,18,20),
      vapor(205,126,14,23),molten(156,98,-4,14,4),molten(205,106,-7,11,4),
      current(131,111,184,117,250,142,4),current(159,125,189,126,210,141,3),swag(115,57,128,58,1,5),
      swag(132,68,148,69,1,5),swag(195,67,205,67,1,6),fixtures(1104,480),
    ],
    'old-republic-research':[
      volcano(229,18,9,-19),ash(229,18,-40,30),ash(114,53,47,44),steam(90,62,29,13),
      vapor(115,113,-20,17),vapor(166,109,20,26),vapor(212,121,16,24),molten(79,64,-4,13,3),
      molten(231,85,-8,33,10),current(121,108,163,113,198,124,3),current(178,120,235,124,253,127,2),
      current(200,124,236,136,255,142,4),
    ],
    'burning-plains':[
      ash(188,37,-61,39),ash(129,49,-51,36),vapor(43,97,-18,27),steam(94,75,-18,15),
      steam(173,65,-10,15),molten(139,108,0,14,5),molten(188,98,2,18,4),molten(240,89,-2,11,3),
      current(252,95,221,99,215,113,5),current(222,114,178,121,156,125,5),
      current(191,130,233,123,255,107,5),
    ],
    'crystal-flats':[
      volcano(101,28,7,-14),ash(101,28,-28,30),steam(74,68,17,17),steam(112,67,29,15),
      vapor(45,108,-27,22),vapor(95,103,9,16),molten(107,48,-3,11,2),molten(162,100,-5,13,5),
      current(117,84,147,87,183,92,1.5),current(185,92,174,95,161,98,2),
      current(176,129,167,135,154,142,1),ice(951,444,1502,662,1556,593),
    ],
    'berkens-flow':[
      volcano(80,60,5,11),ash(80,60,31,36),vapor(129,121,-22,25),vapor(184,107,24,27),
      molten(156,68,-9,14,4),molten(141,101,1,15,6),molten(150,101,0,11,3),
      current(99,91,137,100,184,105,2),current(170,118,199,110,219,117,4),coals(1195,286,1179,326),
      fixtures(1390,507,1490,454,1660,370),
    ],
    'mining-fields':[
      volcano(123,24,9,-16),ash(123,24,-28,35),ash(194,20,21,21),ash(198,20,26,18),ash(220,25,22,15),
      vapor(119,94,-12,15),vapor(188,87,24,29),vapor(232,96,15,11),vapor(236,134,27,29),
      vapor(116,119,8,17),molten(83,61,-2,8,7),current(76,96,89,88,62,81,2),
      current(191,130,220,133,254,142,3),fixtures(1019,752,1174,759,1351,654,1452,635,1572,642),
    ],
    'tulrus-isle':[
      volcano(81,34,9,9),ash(81,34,24,37),ash(219,11,10,19),ash(235,12,12,19),vapor(160,85,22,26),
      steam(192,64,16,14),molten(84,72,-1,7,9),molten(97,69,-2,10,3),current(33,110,51,104,79,120,2),
      swag(199,74,232,69,3,6),lanterns(1161,693,1248,428,1283,604,1484,378,1570,546),
      fixtures(1140,589),
    ],
    'central-volcano':[
      volcano(184,24,13,-19),ash(184,24,-49,41),steam(80,78,17,18),steam(165,70,25,16),
      steam(221,61,6,17),vapor(198,93,17,21),current(132,81,159,84,180,92,2),
      current(154,97,189,101,134,102,3),current(153,115,111,119,83,142,3),coals(1058,331,969,360),
      fixtures(1549,437),
    ],
    'smoking-forest':[
      volcano(224,26,10,18),ash(224,26,18,32),vapor(204,67,8,9),vapor(232,73,10,8),vapor(178,85,8,9),
      vapor(157,86,9,8),vapor(112,106,5,12),vapor(155,109,3,9),vapor(200,123,-6,16),
      vapor(63,140,-26,20),signals(244,334),fixtures(1237,392,1348,478,1601,482),
      molten(184,99,-5,10,5),molten(224,109,-5,15,3),molten(218,106,-4,13,1),
      current(124,89,148,94,174,96,1.5),current(215,94,203,96,185,98,1.7),
      current(140,114,132,116,166,121,1.3),current(164,121,173,124,195,124,2),
      current(191,128,225,134,252,140,3),
    ],
  };
}
