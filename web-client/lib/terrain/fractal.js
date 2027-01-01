// Port of sharedRandom/RandomGenerator and sharedFractal/MultiFractal.
// The native client does all of this in 32-bit float on SSE without FMA, so
// every intermediate is rounded with fround. Perlin lattice offsets (t+4096)
// lose low bits in float; a double port drifts by centimetres on large fractals.
const f=Math.fround;
const IM=2147483647, NTAB=322, IA=16807, IQ=127773, IR=2836;
const NDIV=f(1+f(f(IM-1)/NTAB));

// Numerical Recipes ran1 with Schrage's method, as RandomGenerator.cpp.
export class RandomGenerator {
  constructor(seed=0){this.iv=new Int32Array(NTAB);this.setSeed(seed);}
  setSeed(seed){this.iy=0;this.idnum=-(seed|0)|0;}
  random(){
    let k;
    if(this.idnum<=0||!this.iy){
      const neg=-this.idnum|0;this.idnum=neg<1?1:neg;
      for(let j=NTAB+7;j>=0;--j){
        k=this.idnum/IQ|0;
        this.idnum=IA*(this.idnum-k*IQ)-IR*k|0;
        if(this.idnum<0)this.idnum=this.idnum+IM|0;
        if(j<NTAB)this.iv[j]=this.idnum;
      }
      this.iy=this.iv[0];
    }
    k=this.idnum/IQ|0;
    this.idnum=IA*(this.idnum-k*IQ)-IR*k|0;
    if(this.idnum<0)this.idnum=this.idnum+IM|0;
    const j=Math.trunc(f(f(this.iy)/NDIV));
    this.iy=this.iv[j];
    this.iv[j]=this.idnum;
    return this.iy;
  }
}

const B=256, BM=255, N=4096;
const scurve=t=>f(f(f(3-f(2*t))*t)*t);
const lerp=(t,a,b)=>f(a+f(t*f(b-a)));

export class Noise {
  constructor(seed=0){
    this.p=new Int32Array(B+B+2);
    this.g1=new Float32Array(B+B+2);
    this.g2=new Float32Array((B+B+2)*2);
    const r=new RandomGenerator(seed), p=this.p, g=this.g2;
    let i;
    for(i=0;i<B;i++){
      p[i]=i;
      this.g1[i]=((r.random()%(B+B))-B)/B;
      for(let j=0;j<2;j++)g[2*i+j]=((r.random()%(B+B))-B)/B;
      const s=f(Math.sqrt(f(f(g[2*i]*g[2*i])+f(g[2*i+1]*g[2*i+1]))));
      if(s>0){g[2*i]=f(g[2*i]/s); g[2*i+1]=f(g[2*i+1]/s);}
    }
    while(--i){
      const k=p[i], j=r.random()%B;
      p[i]=p[j]; p[j]=k;
    }
    for(i=0;i<B+2;i++){p[B+i]=p[i];this.g1[B+i]=this.g1[i];g[2*(B+i)]=g[2*i];g[2*(B+i)+1]=g[2*i+1];}
  }
  value1(x){
    if(!Number.isFinite(x))return 0;
    const t=f(x+N);
    if(!Number.isFinite(t))return 0;
    const ft=Math.floor(t), b0=ft&BM, b1=(b0+1)&BM, r0=f(t-ft), r1=f(r0-1);
    return lerp(scurve(r0),f(r0*this.g1[this.p[b0]]),f(r1*this.g1[this.p[b1]]));
  }
  value(x,y){
    if(!Number.isFinite(x)||!Number.isFinite(y))return 0;
    const p=this.p, g=this.g2;
    let t=f(x+N);
    if(!Number.isFinite(t))return 0;
    let ft=Math.floor(t);
    const bx0=ft&BM, bx1=(bx0+1)&BM, rx0=f(t-ft), rx1=f(rx0-1);
    t=f(y+N);
    if(!Number.isFinite(t))return 0;
    ft=Math.floor(t);
    const by0=ft&BM, by1=(by0+1)&BM, ry0=f(t-ft), ry1=f(ry0-1);
    const sx=scurve(rx0), sy=scurve(ry0);
    const i=p[bx0], j=p[bx1];
    let b=p[i+by0]<<1;
    const u0=f(f(rx0*g[b])+f(ry0*g[b+1]));
    b=p[j+by0]<<1;
    const v0=f(f(rx1*g[b])+f(ry0*g[b+1]));
    const a=lerp(sx,u0,v0);
    b=p[i+by1]<<1;
    const u1=f(f(rx0*g[b])+f(ry1*g[b+1]));
    b=p[j+by1]<<1;
    const v1=f(f(rx1*g[b])+f(ry1*g[b+1]));
    const c=lerp(sx,u1,v1);
    return lerp(sy,a,c);
  }
}

const RULES=['add','multiply','crest','turbulence','crestClamp','turbulenceClamp'];
const clamp01=v=>v<0?0:v>1?1:v;
const LOG_HALF=f(Math.log(.5));

// MultiFractal::getValueCache. The cache itself only avoids recomputation
// for the same pole, so a plain evaluation is equivalent.
export class MultiFractal {
  // totalOctaves exists for AffectorRiver: its constructor sets three octaves
  // after the default two already fixed the normalizing amplitude.
  constructor({seed=0,useBias=false,bias=.5,useGain=false,gain=.7,octaves=2,frequency=4,
    amplitude=.5,scaleX=.01,scaleY=.01,offsetX=0,offsetY=0,rule=0,totalOctaves=octaves}={}){
    const ruleName=Number.isInteger(rule)&&rule>=0&&rule<RULES.length?RULES[rule]:undefined;
    if(!ruleName)throw Error('Unknown fractal combination rule '+rule);
    if(!Number.isInteger(octaves)||octaves<0||octaves>64)throw Error('Invalid fractal octaves '+octaves);
    if(!Number.isInteger(totalOctaves)||totalOctaves<0||totalOctaves>64)throw Error('Invalid fractal totalOctaves '+totalOctaves);
    for(const [k,v] of [['bias',bias],['gain',gain],['frequency',frequency],['amplitude',amplitude],['scaleX',scaleX],['scaleY',scaleY],['offsetX',offsetX],['offsetY',offsetY]]){
      if(!Number.isFinite(v))throw Error('Invalid fractal '+k+' '+v);
    }
    Object.assign(this,{seed,useBias,bias,useGain,gain,octaves,frequency,amplitude,
      scaleX,scaleY,offsetX,offsetY,rule:ruleName});
    let total=0, a=1;
    for(let i=0;i<totalOctaves;i++,a=f(a*amplitude))total=f(total+a);
    this.ooTotal=total!==0&&Number.isFinite(total)?f(1/total):0;
    this.noise=new Noise(seed);
  }
  // MultiFractal::getValue(float): the 1D combination functions add the
  // offset once, before the octave loop, unlike the 2D cached path.
  value1(x){
    return this.#sum(f(f(x*this.scaleX)+this.offsetX),0,true);
  }
  value(x,y){
    return this.#sum(f(x*this.scaleX),f(y*this.scaleY),false);
  }
  #sum(x,y,oneD){
    if(!Number.isFinite(x)||!Number.isFinite(y))return 0;
    const {octaves,rule,noise,offsetX,offsetY}=this;
    let frequency=1, amplitude=1, sum=0;
    for(let i=0;i<octaves;i++,frequency=f(frequency*this.frequency),amplitude=f(amplitude*this.amplitude)){
      if(!Number.isFinite(frequency)||!Number.isFinite(amplitude))break;
      let n=oneD?noise.value1(f(x*frequency))
        :noise.value(f(f(x*frequency)+f(offsetX*frequency)),f(f(y*frequency)+f(offsetY*frequency)));
      if(rule==='crest')n=f(1-Math.abs(n));
      else if(rule==='turbulence')n=Math.abs(n);
      else if(rule==='crestClamp')n=f(1-clamp01(n));
      else if(rule==='turbulenceClamp')n=clamp01(n);
      const next=f(sum+f(amplitude*n));
      if(!Number.isFinite(next))break;
      sum=next;
    }
    if(this.useSin)sum=f(Math.sin(f(x+sum)));
    let result=rule==='add'||rule==='multiply'
      ? f(f(f(sum*this.ooTotal)+1)*.5) : f(sum*this.ooTotal);
    if(this.useBias&&this.bias>0&&this.bias<1)result=result>0?f(Math.pow(result,f(f(Math.log(this.bias))/LOG_HALF))):0;
    if(this.useGain&&this.gain>0&&this.gain<1){
      const a=result;
      if(a<.001)result=0;
      else if(a>.999)result=1;
      else{
        const p=f(f(Math.log(f(1-this.gain)))/LOG_HALF);
        result=a<.5?f(f(Math.pow(f(2*a),p))*.5):f(1-f(f(Math.pow(f(2*f(1-a)),p))*.5));
      }
    }
    return Number.isFinite(result)?result:0;
  }
}
