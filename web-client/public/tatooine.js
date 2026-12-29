// The painting is the fallback. The two source plates share a 1672 x 941 frame.
const W = 1672, H = 941;
const { sin, cos, PI, min, max } = Math;
const clamp = x => max(0, min(1, x));
function smooth(x) {
  x = clamp(x);
  return x * x * (3 - 2 * x);
}

function buffer(w, h) {
  const b = document.createElement('canvas');
  b.width = w;
  b.height = h;
  return b.getContext('2d');
}

// Mask the painted hull once. Exhaust is drawn behind its two engine bells.
function freighter(image) {
  const hull = buffer(158, 60);
  hull.translate(-830, -216);
  hull.clip(new Path2D('M833 241 L835 230 839 227 860 224 866 225 873 223 884 223 886 221 891 223 895 220 900 224 911 224 917 227 927 226 937 229 943 227 948 231 961 234 975 240 985 251 984 258 977 265 968 265 965 268 951 266 951 269 955 271 954 273 937 272 939 268 939 266 928 266 925 269 890 268 889 266 895 265 895 263 883 262 856 260 847 257 841 254 839 249 851 246 840 245Z'));
  hull.drawImage(image, 0, 0);
  return hull.canvas;
}

function wake(c, x, y, length, radius, strength) {
  c.save();
  c.translate(x, y);
  c.globalCompositeOperation = 'lighter';
  c.globalAlpha *= strength;
  const line = c.createLinearGradient(-length, 0, 0, 0);
  line.addColorStop(0, '#429afa00');
  line.addColorStop(.8, '#2a85ed55');
  line.addColorStop(1, '#74d4ffed');
  c.fillStyle = line;
  c.beginPath();
  c.moveTo(-length, -0.3);
  c.lineTo(0, -radius);
  c.lineTo(0, radius);
  c.lineTo(-length, .3);
  c.fill();
  c.scale(radius * 9, radius * 4);
  const glow = c.createRadialGradient(0,0,0,0,0,1);
  glow.addColorStop(0, '#9fcaff');
  glow.addColorStop(.28, '#207aff88');
  glow.addColorStop(1, '#005aff00');
  c.fillStyle = glow;
  c.fillRect(-1,-1,2,2);
  c.restore();
}

// Recede along an ascending flight path. Each crossing starts behind the
// overhang and finishes past the right edge, including the engine trails.
function traffic(c, hull, t) {
  const u = ((t + 7) % 54) / 54;
  const depth = 1 + .86 * u;
  const x = 635 + 2300 * u / depth;
  const y = 269 - 195 * u / depth - 20 * sin(PI * u);
  const scale = 1.14 / depth;
  c.save();
  c.globalAlpha = smooth((x-635)/140);
  const trail = smooth((x-635)/260);
  c.translate(x, y);
  c.rotate(-.086 + .035 * sin(PI*u));
  c.scale(scale, scale);
  const light = .89 + .053 * sin(4*t) + .035 * sin(6.7*t);
  wake(c, -67,-5,196*trail,2.1,light);
  wake(c, -61, 6,164*trail,1.7,light);
  c.drawImage(hull,-78,-29);
  c.restore();

  // Much lower contrast out in the dust. Fade before the explorer's silhouette.
  for (const [offset, duration, height, size] of [[.54,43,390,1],[.83,61,402,.61]]) {
    const p = (t/duration + offset) % 1;
    const px = 968 + 460*p;
    c.save();
    c.globalAlpha = .66 * smooth(p*6) * smooth((1-p)*6);
    c.translate(px, height + 8*(offset-p));
    c.scale(.185*size,.155*size);
    wake(c,-65,0,220,7,1);
    c.drawImage(hull,-78,-29);
    c.restore();
  }
}

// The plume origins and drift are measured in the painting's coordinates.
const chimneys = [
  // x, y, rise, drift, opacity, seconds from roof to dispersal
  [703,412,64,49,.94,12], [920,424,36,26,.79,20], [1059,436,35,26,.72,22],
  [1233,442,32,22,.65,24], [1317,449,35,25,.56,23]
];

function chimneySmoke(plate) {
  // Recover the haze along each painted plume from the adjacent sky on
  // the same scanline. Preserve darker antennas and roofs in front of it.
  const patches = chimneys.map(([x,y,rise,drift]) => {
    const w = drift+64, h = rise+26;
    const patch = buffer(w,h);
    patch.drawImage(plate,24-x,h-y);
    const pixels = patch.getImageData(0,0,w,h);
    const d = pixels.data;
    for (let j=0;j<rise;j++) {
      const u = j/rise;
      const mid = Math.round(24 + drift*u**1.24);
      const r = Math.round((.11+.15*smooth(u*3))*rise);
      const row = (h-1-j)*w;
      const l = (row+mid-r)*4, b = l+8*r;
      for (let k=-r+1;k<r;k++) {
        const p = (row+mid+k)*4;
        const blend = smooth((1-Math.abs(k)/r)*3)*smooth((1-u)*6);
        for (let channel=0;channel<3;channel++) {
          const sky = d[l+channel]+(d[b+channel]-d[l+channel])*(k+r)/(2*r);
          d[p+channel] -= max(0,d[p+channel]-sky)*blend*.94;
        }
      }
    }
    patch.putImageData(pixels,0,0);
    return patch.canvas;
  });
  const puff = buffer(64,64);
  const haze = puff.createRadialGradient(32,32,0,32,32,32);
  haze.addColorStop(0,'#fff1cf');
  haze.addColorStop(.45,'#ffdfbd99');
  haze.addColorStop(1,'#ffd2b000');
  puff.fillStyle=haze;
  puff.fillRect(0,0,64,64);

  return (c,t) => {
    c.save();
    chimneys.forEach(([x,y,rise,drift,opacity,duration],i) => {
      const patch = patches[i];
      c.globalAlpha=1;
      c.drawImage(patch,x-24,y-patch.height);
      // Overlapping eddies widen and disperse as they leave the chimney.
      const base = rise*.053;
      c.globalAlpha=opacity*.49;
      c.drawImage(puff.canvas,x-base,y-1.65*base,2*base,2*base);
      const clock=t/duration+i*.37;
      for (let n=0;n<42;n++) {
        const u=(clock+n/42)%1;
        const phase=2*PI*n/42;
        const curl=phase*5+u*8;
        const radius=rise*(.044+.17*u)*(1+.19*sin(phase*7));
        const px=x+drift*u**1.24+radius*smooth(u*6)*(.48*sin(curl)+.4*sin(phase*3+u*4));
        const py=y-rise*u+radius*.4*cos(curl);
        c.globalAlpha=opacity*.32*smooth(u*40)*(1-u)**1.6;
        c.drawImage(puff.canvas,px-radius,py-radius,2*radius,2*radius);
      }
    });
    c.restore();
  };
}

// A strip of cloth tied to the collar. Damped springs carry gusts outward.
// Each cross-section has separate upper and lower edge motion and depth.
// Project the moving fabric into a small texture, keeping the cutouts in the hem.
function scarf(image) {
  const w = 208, h = 134, left = 1440, top = 376;
  const area = buffer(w,h);
  area.drawImage(image,-left,-top);
  const src = area.getImageData(0,0,w,h).data;
  const out = area.createImageData(w,h);
  const dst = out.data;
  // Separate the dark rust fabric from the pink sky, hair and pack.
  const mask = new Path2D('M1444 415 L1460 401 1475 399 1486 401 1494 408 1540 400 1643 405 1643 445 1583 439 1608 462 1616 470 1616 484 1585 478 1555 481 1508 461 1497 437 1460 419Z');
  for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
    const i = (y*w+x)*4;
    // Dark folds can be nearly black. Key against the sky's blue
    // component so they stay opaque all the way to the shoulder.
    src[i+3] = area.isPointInPath(mask,x+left,y+top)
      ? 255*smooth((119-src[i+2])/47) : 0;
    for (let k=0;k<3;k++) src[i+k] *= src[i+3]/255;
  }

  const count = 32;
  const chain = () => ({ pos:new Float32Array(count+1), vel:new Float32Array(count+1) });
  const upper=chain(), lower=chain(), depth=chain();
  function advance({pos,vel},time,phase,force) {
    for (let i=1;i<=count;i++) {
      const f=i/count, a=time*3.6 - f*6.9 + phase;
      const wind = force*f*(sin(a) + .34*sin(1.8*a + time*.68) + .38*sin(time*1.6-f*3));
      const bend = pos[i-1]+pos[min(count,i+1)]-2*pos[i];
      vel[i] += (wind + bend*900 - pos[i]*53 - vel[i]*9)/120;
    }
    for (let i=1;i<=count;i++) pos[i] += vel[i]/120;
  }
  let time = -2;
  function sample(line, x) {
    const v = clamp((x-49)/140)*count, n = Math.floor(v);
    return line.pos[n] + (line.pos[min(count,n+1)]-line.pos[n])*(v-n);
  }
  return (c,t) => {
    while (time < t) {
      advance(upper,time,0,480);
      advance(lower,time,-.57,610);
      advance(depth,time,1.55,365);
      time += 1/120;
    }
    dst.fill(0);
    for (let x=1;x<w-1;x++) {
      const z = sample(depth,x);
      const sx = x - z*.37, ix = Math.floor(sx), fx=sx-ix;
      const a=sample(upper,x), b=sample(lower,x);
      const shade=1+.055*(sample(depth,x+3)-sample(depth,x-3));
      for (let y=8; y<h-3; y++) {
        const v=clamp((y-42)/49);
        const sy=y-a-(b-a)*v-z*v*(1-v);
        const iy=Math.floor(sy), fy=sy-iy;
        if (iy<0 || iy>=h-1 || ix<0 || ix>=w-1) continue;
        const i=(iy*w+ix)*4, j=(y*w+x)*4;
        if (!(src[i+3]|src[i+7]|src[i+w*4+3]|src[i+w*4+7])) continue;
        for(let k=3;k>=0;k--) {
          const p=i+k, q=p+w*4;
          const value=(src[p]*(1-fx)+src[p+4]*fx)*(1-fy)+(src[q]*(1-fx)+src[q+4]*fx)*fy;
          dst[j+k]=k===3 ? value : value*shade*255/(dst[j+3]||255);
        }
      }
    }
    area.putImageData(out,0,0);
    c.drawImage(area.canvas,left,top);
  };
}

export function animateTatooine(original, canvas, world) {
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let draw, frame, last, elapsed = 0, loading = false, stopped = false;
  function tick(now) {
    if (last !== undefined) elapsed += min(.08, (now-last)/1000);
    last = now;
    draw(elapsed);
    canvas.hidden = false;
    frame = requestAnimationFrame(tick);
  }

  async function sync() {
    if (stopped || motion.matches || document.hidden || original.parentElement.hasAttribute('data-covered') || (world && !world.hidden && world.dataset.painting !== 'tatooine')) {
      cancelAnimationFrame(frame);
      frame = last = undefined;
      canvas.hidden = true;
      return;
    }
    if (frame !== undefined || loading) return;
    if (!draw) {
      loading = true;
      try {
        const plate = new Image();
        plate.src = canvas.dataset.plate;
        await Promise.all([original.decode(), plate.decode()]);
        if (stopped || [original, plate].some(img => img.naturalWidth !== W || img.naturalHeight !== H)) return;
        const c = canvas.getContext('2d', {alpha:false});
        const hull = freighter(original);
        const cloth = scarf(original);
        const smoke = chimneySmoke(plate);
        c.drawImage(plate,0,0);
        draw = t => {
          // Restore overlapping areas before drawing the moving layers.
          for (const [x,y,w,h] of [[462,115,1210,204],[890,367,545,48],[1440,376,208,134]]) {
            c.drawImage(plate,x,y,w,h,x,y,w,h);
          }
          smoke(c,t);
          traffic(c,hull,t);
          cloth(c,t);
        };
      } catch {
        return; // Keep the static painting if decoding or canvas is unavailable.
      } finally { loading = false; }
      sync();
      return;
    }
    frame = requestAnimationFrame(tick);
  }
  motion.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);
  const observer = new MutationObserver(sync);
  observer.observe(original.parentElement, {attributes:true,attributeFilter:['data-covered']});
  if (world) observer.observe(world,{attributes:true,attributeFilter:['hidden','data-painting']});
  sync();
  return () => {
    stopped = true;
    cancelAnimationFrame(frame);
    observer.disconnect();
    motion.removeEventListener('change', sync);
    document.removeEventListener('visibilitychange', sync);
  };
}

const original = document.querySelector('#tatooine-still');
if (original) animateTatooine(original, document.querySelector('#tatooine-flight'), document.querySelector('#world'));
