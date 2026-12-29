(() => {
  const el=(tag,attrs={},label='')=>{
    const n=document.createElement(tag)
    for(const [k,v]of Object.entries(attrs))n.setAttribute(k,v)
    if(label)n.textContent=label
    return n
  }
  const $=s=>document.querySelector(s)
  const $$=s=>Array.from(document.querySelectorAll(s))
  // Keep the source table and worked totals for print and script-free readers.
  const metric = (parent, name, key) => {
    const item=el('span',{},name)
    const value=el('strong',{'data-metric':key})
    item.append(value)
    parent.append(item)
    return value
  }
  const measure=(target,value,unit='')=>{
    target.textContent=value.toLocaleString('en-US')+unit
  }
  const exampleButton=(label,action)=>{
    const b=el('button',{type:'button'},label)
    b.addEventListener('click',action)
    return b
  }
  const matrixSource=$('#asset-overlap + p + .scrolltable')
  if (matrixSource) {
    const rows=Array.from(matrixSource.querySelectorAll('tbody tr')).slice(0,-1).map(tr=>{
      const [name,size,users]=Array.from(tr.cells,c=>c.textContent.trim())
      return {name,size:parseInt(size,10),users:users.split(/,\s*/)}
    })
    const clients=['A','B','C']
    if (rows.length && rows.every(r=>Number.isFinite(r.size)&&r.users.every(c=>clients.includes(c)))) {
      const box=el('section',{class:'allocation',id:'overlap-model','aria-label':'Shared asset estimates'})
      const grid=el('table',{'aria-label':'Resources used by each client'})
      const head=grid.createTHead().insertRow()
      for (const title of ['Resource',...clients,'Saved']) head.append(el('th',{scope:'col'},title))
      const body=grid.createTBody()
      for (const row of rows) {
        const tr=body.insertRow()
        const name=el('th',{scope:'row'},row.name)
        name.append(el('small',{},row.size+' MiB'))
        tr.append(name)
        row.fields=clients.map(c=>{
          const label=el('label')
          const field=el('input',{type:'checkbox','aria-label':'Client '+c+', '+row.name,autocomplete:'off'})
          field.defaultChecked=row.users.includes(c)
          label.append(field)
          tr.insertCell().append(label)
          return field
        })
        row.amount=tr.insertCell()
      }
      const tools=el('div',{class:'allocation-tools'})
      const summary=el('div',{class:'allocation-summary','aria-live':'polite','aria-atomic':'true'})
      const logical=metric(summary,'Separate copies','logical')
      const unique=metric(summary,'Shared pool','unique')
      const saved=metric(summary,'Storage saved','saved')
      const legend=el('p',{class:'allocation-note'})
      const update=()=>{
        let bytes=0, live=0, refs=0, objects=0
        for (const {size,fields,amount} of rows) {
          const n=fields.filter(f=>f.checked).length
          bytes+=n*size
          refs+=n
          if (n) { live+=size; ++objects }
          measure(amount,Math.max(n-1,0)*size,' MiB')
        }
        measure(logical,bytes,' MiB')
        measure(unique,live,' MiB')
        measure(saved,bytes-live,' MiB')
        legend.textContent=refs+(refs===1?' reference':' references')+' · '+objects+
          (objects===1?' stored object':' stored objects')+' · Estimated GPU storage'
      }
      const set=test=>{
        for (const r of rows) r.fields.forEach((f,i)=>{f.checked=test(f,i)})
        update()
      }
      tools.append(exampleButton('Without B',()=>set((f,i)=>f.defaultChecked&&i!==1)),
        exampleButton('All shared',()=>set(()=>true)),exampleButton('Reset',()=>set(f=>f.defaultChecked)))
      box.append(grid,tools,summary,legend)
      box.addEventListener('change',update)
      window.addEventListener('pageshow',update)
      update()
      const intro=matrixSource.previousElementSibling
      const example=matrixSource.nextElementSibling
      if (example?.matches('p')) example.classList.add('static-example')
      intro.classList.add('static-example')
      matrixSource.classList.add('static-example')
      matrixSource.before(el('p',{class:'interactive-hint'},'Each check marks a client using the same asset. The pool keeps one copy until the last client releases it.'),box)
    }
  }
  const games=$('#multiple-games')
  if (games && $('#archive-reads-and-callbacks')) {
    const box=el('section',{id:'thread-model',class:'allocation','aria-label':'Default worker counts'})
    const sliders=el('div',{class:'allocation-settings'})
    const slider=(id,label,initial,max)=>{
      const container=el('div')
      const control=el('label',{for:id},label)
      const number=el('output',{for:id})
      control.append(number)
      const field=el('input',{id,type:'range',min:1,max,step:1,value:initial})
      container.append(control,field)
      sliders.append(container)
      return {field,number}
    }
    const modules=slider('game-count','Clients',4,16)
    const cores=slider('cpu-count','Reported processors',8,64)
    const summary=el('div',{class:'allocation-summary','aria-live':'polite','aria-atomic':'true'})
    const prepared=metric(summary,'Prewarmed workers','workers')
    const unpackers=metric(summary,'Extra unpackers','archive')
    const terrain=metric(summary,'Terrain threads','terrain')
    const details=el('p',{class:'allocation-note'})
    const update=()=>{
      const n=modules.field.valueAsNumber, cpu=cores.field.valueAsNumber
      const loaders=cpu>=8?2:cpu>=4?1:0
      const ground=cpu>=8?3:cpu>=6?2:1
      measure(modules.number,n)
      measure(cores.number,cpu)
      measure(prepared,n*23)
      measure(unpackers,n*loaders)
      measure(terrain,n*ground)
      details.textContent='Initial Wasm memory · '+(n*256).toLocaleString('en-US')+' MiB across '+
        n+(n===1?' module':' modules')+'. Physical memory use varies.'
    }
    box.append(sliders,summary,details)
    box.addEventListener('input',update)
    window.addEventListener('pageshow',update)
    update()
    const first=games.nextElementSibling, second=first?.nextElementSibling
    if (first?.matches('p') && second?.matches('p')) {
      first.classList.add('static-example')
      second.classList.add('static-example')
      second.after(el('p',{class:'interactive-hint'},'Each client prepares 23 workers by default. File unpackers and terrain threads use workers from that pool. The browser schedules active threads across the available processors.'),box)
    }
  }
  for (const card of $$('.sharing')) {
    const copies=card.querySelector('#copies'), common=card.querySelector('#common')
    const result=(query,text)=>{card.querySelector(query).textContent=text}
    const update=()=>{
      const count=copies.valueAsNumber, size=common.valueAsNumber
      const unit=n=>n.toLocaleString('en-US',{maximumFractionDigits:2})+' MiB'
      result('output[for="copies"]',count)
      result('output[for="common"]',unit(size))
      common.setAttribute('aria-valuetext',unit(size))
      result('[data-logical]',unit(count*size))
      result('[data-pool]',unit(size))
      result('[data-saved]',unit((count-1)*size))
      result('[data-private]',unit(3840*2160*7*count/1048576))
      card.querySelector('.sharing-bar').replaceChildren(...Array.from({length:count},()=>el('span')))
      card.querySelector('.sharing-bar').hidden=!size
    }
    card.addEventListener('input',update)
    window.addEventListener('pageshow',update)
    update()
    card.hidden=false
  }
  // Read the current field value on back navigation as well as on keyboard and pointer changes.
  for (const example of $$('.tiles')) {
    const controls = example.querySelector('fieldset')
    const show = () => {
      const overlap = controls.querySelector('input:checked')?.value === 'overlap'
      example.dataset.layout = overlap ? 'overlap' : 'touch'
      example.querySelector('[data-position]').textContent = overlap ? 'x = 15' : 'x = 16'
      example.querySelector('[data-total]').textContent = overlap ? '3 batches' : '2 batches'
      example.querySelector('[data-order]').textContent = overlap ? 'Draw A, then B, then A on top.' : 'Draw both A icons, then B.'
    }
    controls.hidden = false
    controls.addEventListener('change', show)
    window.addEventListener('pageshow', show)
    show()
  }

  for (const widget of document.querySelectorAll('.optics')) {
    const redraw=()=>{
      const rate=widget.querySelector('input:checked').value
      for(const panel of widget.querySelectorAll('[data-hz]'))panel.hidden=panel.dataset.hz!==rate
    }
    redraw()
    widget.hidden=false
    widget.addEventListener('change',redraw)
    window.addEventListener('pageshow',redraw)
  }
  const root=document.documentElement
  const scrollInto=n=>n?.scrollIntoView({block:'nearest',inline:'nearest'})
  const input=$('#query')
  const results=$('#results')
  const openDialog=target=>{
    if(!target||target.open)return
    target.showModal()
    if(target.id==='find'){
      input.value=''
      find('')
      input.focus()
    }else if(target.id==='nav'){
      const link=target.querySelector('[aria-current]')
      if(link){link.focus();scrollInto(link)}
    }
  }
  for(const trigger of $$('[data-dlg]'))trigger.onclick=()=>openDialog(document.getElementById(trigger.dataset.dlg))
  for(const close of $$('[data-dismiss]'))close.onclick=()=>close.closest('dialog').close()
  for(const modal of $$('dialog')){
    modal.addEventListener('click',event=>{
      if(event.target!==modal)return
      const r=modal.getBoundingClientRect()
      if(event.clientX<r.left||event.clientX>=r.right||event.clientY<r.top||event.clientY>=r.bottom)modal.close()
    })
  }
  const updateTheme=()=>{
    const hint='Use '+(root.dataset.theme==='dark'?'light':'dark')+' theme'
    $('.theme').title=hint;$('.theme').setAttribute('aria-label',hint)
  }
  updateTheme()
  $('.theme').onclick=()=>{
    const theme=root.dataset.theme==='dark'?'light':'dark'
    root.dataset.theme=theme
    updateTheme()
    try{localStorage.setItem('swg-field-theme',theme)}catch{}
  }
  const fold=s=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[‘’]/g,"'").replace(/[–—]/g,'-')
  const records=window.guideIndex.flatMap(item=>{
    const sections=item.sections||[{text:item.name,start:0}]
    return sections.map(({id,text,start,labels=[]},i)=>{
      const lines=item.terms.slice(start,sections[i+1]?.start).trim().split('\n')
      const heading=fold(text)
      const label=i?'':fold(item.label)
      const body=lines.map(fold)
      const alias=i?'':item.key
      const all=[heading,label,alias,...body,i?'':fold(item.intro)].join('\n')
      return {item,id,text,lines,heading,label,alias,body,all,labels:labels.map(fold)}
    })
  })
  // Keep partial typing useful. Once a script name is complete, require that
  // whole name so an ordinary gateway command never selects its MULTI variant.
  const scriptNames=s=>s.match(/\bnpm (?:--silent )?run [\w:-]+/g)||[]
  const scripts=new Set(window.guideIndex.flatMap(item=>scriptNames(fold(item.terms))))
  function search(key,words,quoted){
    const ranked=[]
    const script=scripts.has(key)
    for(const record of records){
      const {heading,label,alias,body,all,labels}=record
      const matches=quoted||script?all.includes(key):words.every(w=>all.includes(w))
      if(!matches)continue
      const title=alias===key||alias.replaceAll('-',' ')===key?115:heading===key||label===key?110:
        heading.includes(key)||label.includes(key)?80:heading===words.join(' ')?78:0
      const literal=labels.includes(key)
      let best=0,at=0
      body.forEach((line,i)=>{
        if(script&&!scriptNames(line).includes(key))return
        // Prefer examples, settings and exact labels in troubleshooting tables.
        const n=line===key?104:line.startsWith(key+'=')?102:line.startsWith(key+' · ')?(literal?98:94):
          line.includes(key)?60:words.reduce((sum,w)=>sum+(line.includes(w)?1:0),0)/words.length*30
        if(n>best){at=i;best=n}
      })
      if(script&&!best)continue
      if(title&&best<60)at=0
      const weight=words.filter(w=>heading.includes(w)).length/words.length+0.2/(at+1)
      ranked.push({record,at,score:Math.max(title,best,literal?96:0)+weight})
    }
    return ranked.sort((a,b)=>b.score-a.score)
  }
  function snippet({lines,item,heading},at,key,words){
    const group=/^\[\w+\]$/,assignment=/^\w+=/
    let start=at
    while(start&&at-start<3&&assignment.test(lines[start])&&assignment.test(lines[start-1]))start--
    if(start&&group.test(lines[start-1]))start--
    let text=lines.slice(start,at+1).join(' ').trim()||item.intro
    if(text.length<90&&!text.includes(' · ')&&lines[at+1]&&!group.test(lines[at+1]))text+=' · '+lines[at+1]
    const lower=fold(text)
    const hit=lower.includes(key)?lower.indexOf(key):heading===words.join(' ')?0:lower.indexOf(words.find(w=>lower.includes(w))||'')
    const from=hit<60?0:Math.max(0,text.lastIndexOf(' ',hit-40)+1,hit-60)
    const end=from+170
    const to=text.length<=end?text.length:Math.max(from+145,text.lastIndexOf(' ',end))
    return (from?'… ':'')+text.slice(from,to).trim()+(to<text.length?' …':'')
  }
  function highlight(tag,text,key){
    const node=el(tag)
    const at=key?fold(text).indexOf(key):-1
    if(at<0)node.textContent=text
    else node.append(text.slice(0,at),el('mark',{},text.slice(at,at+key.length)),text.slice(at+key.length))
    return node
  }
  function find(value){
    const query=fold(value.trim()).replace(/\s+/g,' ')
    const key=query.replace(/^[`"'“](.+)[`"'”]$/,'$1').trim()
    const words=[...new Set(key.split(/\s+|(?<=\w)[_.-](?=\w)/).filter(Boolean))]
    const hits=key?search(key,words,key!==query):window.guideIndex.slice(0,4).map(item=>({record:{item,text:item.name}}))
    const count=hits.length
    $('#matches').textContent=!key?'Quick links':count?count+(count===1?' result':' results'):'No matches. Try a shorter phrase or a setting name.'
    results.replaceChildren()
    for(const {record,at} of hits){
      const {item,id,text}=record
      const a=el('a',{href:item.url+(id?'#'+encodeURIComponent(id):'')})
      const path=item.chapter+(text===item.name?'':' / '+item.label)
      a.append(el('small',{},path),highlight('strong',text,key),highlight('span',key?snippet(record,at,key,words):item.intro,key))
      a.addEventListener('click',()=>$('#find').close())
      results.append(a)
    }
    $('#find').scrollTop=0
  }
  input.oninput=()=>find(input.value)
  window.addEventListener('keydown',event=>{
    const q=event.key
    if($('#find').open){
      if(event.isComposing)return
      if(q==='Escape'){event.preventDefault();$('#find').close();return}
      const choices=$$('#results a')
      const index=choices.indexOf(document.activeElement)
      if(event.target===input&&q==='Enter'&&choices.length){event.preventDefault();choices[0].click()}
      if(q==='ArrowUp'||q==='ArrowDown'){
        event.preventDefault()
        const next=q==='ArrowUp'?index-1:index+1
        const hit=next<0?input:choices[Math.min(choices.length-1,next)]
        hit?.focus()
      }
      return
    }
    if($('dialog[open]')||event.isComposing||event.altKey||event.target.closest('input,textarea,select,[contenteditable]'))return
    if((q==='/'&&!event.ctrlKey&&!event.metaKey)||((event.ctrlKey||event.metaKey)&&q.toLowerCase()==='k')){
      event.preventDefault();openDialog($('#find'))
    }
  })

  const currentHeading = $('.short-toc .now')
  const compactToc = $('details.short-toc')
  if (compactToc) {
    compactToc.addEventListener('click',ev=>{
      if (!ev.target.closest('a')) return
      compactToc.open=false
    })
    document.addEventListener('keydown', ev=>{
      if (ev.key==='Escape'&&compactToc.open&&!$('dialog[open]')) {
        compactToc.open=false
        compactToc.querySelector('summary').focus()
      }
    })
    document.addEventListener('pointerdown', ev=>{
      if (compactToc.open&&!compactToc.contains(ev.target)) compactToc.open=false
    })
  }
  const wrapSnippets=()=>{
    for(const sample of $$('.snippet')) {
      const code=sample.querySelector('code')
      const lang=code?.className?.replace('language-','')||''
      const banner=el('div',{class:'language'})
      const title=({bash:'Bash',sh:'Shell',console:'Terminal',powershell:'PowerShell',text:'Output',cpp:'C++',js:'JavaScript',javascript:'JavaScript',json:'JSON',ini:'Config',ts:'TypeScript',xml:'XML',html:'HTML',python:'Python',ps1:'PowerShell',glsl:'GLSL'})[lang]||lang||'Example'
      banner.append(el('span',{},title))
      if(['bash','sh','powershell'].includes(lang)) {
        banner.classList.add('term')
        const original=code.textContent,frag=document.createDocumentFragment()
        const re=/(^|\n)([a-zA-Z_][a-zA-Z_0-9]*=)?([^\s\n$"']+)|("(?:[^"\\]|\\.)*?"|'[^']*?')|(^|\s)(--?[a-zA-Z][-\w]+)/gm
        let j=0
        for (const m of original.matchAll(re)){
          frag.append(original.slice(j,m.index))
          if(m[3])frag.append(m[1]+(m[2]||''),el('span',{class:'cmd'},m[3]))
          else if(m[4])frag.append(el('span',{class:'literal'},m[4]))
          else frag.append(m[5],el('span',{class:'opt'},m[6]))
          j=m.index+m[0].length
        }
        frag.append(original.slice(j))
        if(frag.textContent===original)code.replaceChildren(frag)
      }
      sample.prepend(banner)
    }
  }
  wrapSnippets()
  for(const group of $$('.snippet')){
    const code=group.querySelector('pre')
    const button=el('button',{class:'copy',type:'button','aria-label':'Copy code',title:'Copy code'})
    const span=el('span',{'aria-live':'polite'})
    button.innerHTML='<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="1.5"/><path d="M5 16H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1"/></svg>'
    group.querySelector('.language').append(button)
    const label=el('span',{class:'copy-word'},'Copy')
    button.append(label)
    let cooldown
    button.onclick=async()=>{
      clearTimeout(cooldown)
      try{await navigator.clipboard.writeText(code.textContent);span.textContent='Copied'}
      catch{
        const r=document.createRange();r.selectNodeContents(code)
        const s=window.getSelection();s.removeAllRanges();s.addRange(r)
        span.textContent='Text selected'
      }
      label.hidden=true; button.append(span)
      cooldown=setTimeout(()=>{span.remove();label.hidden=false},1750)
    }
  }
  for(const img of $$('.cover img,.prose img')){
    if(img.closest('a'))continue
    const src=img.getAttribute('src')
    const pic=img.closest('picture')||img
    let wrap=pic.closest('.cover')
    if(!wrap){wrap=el('span',{class:'figure'});pic.before(wrap);wrap.append(pic)}
    const label=img.dataset.figure||'cover illustration'
    const trigger=el('button',{class:'magnify',type:'button',title:'Enlarge '+label,'aria-label':'Enlarge '+label,'aria-haspopup':'dialog'})
    trigger.innerHTML='<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 9V4h5m6 0h5v5M9 20H4v-5m16 0v5h-5"/></svg>'
    wrap.append(trigger)
    trigger.onclick=img.onclick=()=>{
      const big=el('img',{alt:img.alt,src:img.currentSrc||src})
      const expand=el('button',{type:'button','aria-label':'Zoom in'})
      expand.append(big)
      expand.onclick=()=>{
        const large=big.classList.toggle('large')
        expand.setAttribute('aria-label',large?'Zoom out':'Zoom in')
        if(!large)$('#zoom').scrollTo(0,0)
      }
      $('#detail').replaceChildren(expand)
      openDialog($('#zoom'))
      $('#zoom').scrollTo(0,0)
    }
  }
  function checkTables(){
    for(const node of $$('.scrolltable,.snippet pre')){
      if(node.scrollWidth-node.clientWidth>1&&node.clientWidth){
        node.tabIndex=0;node.setAttribute('role','region')
        node.setAttribute('aria-label',node.tagName==='PRE'?'Code sample. Scroll horizontally.':'Data table. Scroll horizontally.')
      }else for(const a of ['tabindex','role','aria-label'])node.removeAttribute(a)
    }
  }
  const outline=$$('.summary li a').map(link=>[link,document.getElementById(decodeURIComponent(link.hash.slice(1)))]).filter(x=>x[1])
  const track=$('.progress')
  let pending=false,was=null
  const update=()=>{
    pending=false
    let where=0
    const length=document.documentElement.scrollHeight-window.innerHeight
    const fraction=length>0?Math.min(1,Math.max(0,window.scrollY/length)):0
    if(compactToc) compactToc.classList.toggle('stuck',window.scrollY>150)
    if(track)track.style.transform='scaleX('+fraction+')'
    for(let n=0;n<outline.length;n++)if(outline[n][1].getBoundingClientRect().top<=window.innerHeight*.24)where=n
    const current=outline[fraction>.993?outline.length-1:where]?.[0]
    if(current!==was){
      if(was)was.removeAttribute('aria-current')
      if(current){
        current.setAttribute('aria-current','location')
        if(currentHeading)currentHeading.textContent=current.textContent
        const s=current.closest('.side')
        if(s.clientWidth&&(current.offsetTop-s.scrollTop>s.clientHeight-50||current.offsetTop<s.scrollTop+24))s.scrollTop=current.offsetTop-88
      }
      was=current
    }
  }
  const jump=()=>{
    if(!location.hash)return
    let id
    try{id=decodeURIComponent(location.hash.substring(1))}catch{return}
    const dst=document.getElementById(id)
    if(!dst)return
    for(let e=dst.parentElement;e;e=e.parentElement)if(e.tagName==='DETAILS')e.open=true
    dst.scrollIntoView({block:'start'})
  }
  addEventListener('hashchange',jump)
  addEventListener('resize',()=>{checkTables();update()})
  for(const d of $$('details'))d.addEventListener('toggle',()=>{checkTables();update()})
  addEventListener('scroll',()=>{if(!pending){pending=true;requestAnimationFrame(update)}},{passive:true})
  window.addEventListener('load',async()=>{await document.fonts.ready;checkTables();jump();update()})
  const last=$('.directory [aria-current]')
  if(last){const side=last.closest('.side');if(last.offsetTop>side.clientHeight-24)side.scrollTop=last.offsetTop-120}
  const print=[]
  window.addEventListener('beforeprint',()=>{for(const d of $$('.prose details:not([open])')){print.push(d);d.open=true}})
  window.addEventListener('afterprint',()=>{while(print.length)print.pop().open=false})
  update()
})()
