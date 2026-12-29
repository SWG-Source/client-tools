(() => {
  try {
    const known=localStorage.getItem('swg-field-theme')
    if(known==='dark'||known==='light')document.documentElement.dataset.theme=known
  } catch {}
  document.documentElement.classList.add('interactive')
})()
